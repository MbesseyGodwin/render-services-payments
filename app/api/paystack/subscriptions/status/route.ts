import type { PaymentSnapshot, PaymentTotals } from '@/lib/payment-snapshot'
import { getManagedServicePackage } from '@/lib/subscriptions'

type PaystackTransaction = {
  domain?: string
  status?: string
  amount?: number
  currency?: string
  metadata?: unknown
  created_at?: string
  createdAt?: string
  paid_at?: string | null
  paidAt?: string | null
}

let snapshot: PaymentSnapshot | undefined
let pending: Promise<PaymentSnapshot> | undefined
const CACHE_MS = 60_000

function readPayment(transaction: PaystackTransaction) {
  let metadata = transaction.metadata
  if (typeof metadata === 'string') {
    try {
      metadata = JSON.parse(metadata)
    } catch {
      return
    }
  }
  if (!metadata || typeof metadata !== 'object' || !('service_id' in metadata) || typeof metadata.service_id !== 'string') return
  // Shared invoice checkout appends the selected term to the catalog ID.
  const service = getManagedServicePackage(metadata.service_id)
    ?? getManagedServicePackage(metadata.service_id.replace(/-\d+[dmy]$/, ''))
  if (!service || service.billable === false || service.inquiryOnly) return

  const fields = 'custom_fields' in metadata && Array.isArray(metadata.custom_fields) ? metadata.custom_fields : []
  const usd = fields.find((field) => field?.variable_name === 'usd_total')?.value
  const recordedUsd = typeof usd === 'string' && /^\$?\d[\d,]*(?:\.\d{1,2})?$/.test(usd.trim())
    ? Math.round(Number(usd.replace(/[$,]/g, '')) * 100)
    : undefined
  const cents = transaction.currency === 'USD' ? transaction.amount : recordedUsd
  if (typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0) return { id: service.id, cents }
}

function emptyTotals(): PaymentTotals {
  return { successful: 0, failed: 0, abandoned: 0, other: 0, grossMinor: {} }
}

function recordTransaction(totals: PaymentTotals, transaction: PaystackTransaction) {
  const status = transaction.status
  if (status === 'success') totals.successful++
  else if (status === 'failed') totals.failed++
  else if (status === 'abandoned') totals.abandoned++
  else totals.other++

  const { currency, amount } = transaction
  if (status === 'success' && currency && /^[A-Z]{3}$/.test(currency) &&
      typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0) {
    totals.grossMinor[currency] = (totals.grossMinor[currency] ?? 0) + amount
  }
}

// West Africa Time is UTC+1 throughout the year.
function lagosMonth(date: string) {
  const time = Date.parse(date)
  return Number.isFinite(time) ? new Date(time + 3_600_000).toISOString().slice(0, 7) : ''
}

async function loadSnapshot(secret: string, mode: PaymentSnapshot['mode']): Promise<PaymentSnapshot> {
  const amounts = new Map<string, Set<number>>()
  const to = new Date().toISOString()
  const signal = AbortSignal.timeout(15_000)
  const totals = emptyTotals()
  const [year, month] = lagosMonth(to).split('-').map(Number)
  const months = Array.from({ length: 6 }, (_, index) => ({
    month: new Date(Date.UTC(year, month - 6 + index, 1)).toISOString().slice(0, 7),
    ...emptyTotals(),
  }))
  const monthlyTotals = new Map(months.map((item) => [item.month, item]))

  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ perPage: '100', page: String(page), to })
    const response = await fetch(`https://api.paystack.co/transaction?${query}`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: 'no-store',
      signal,
    })
    if (!response.ok) throw new Error('Paystack transaction lookup failed')
    const result = await response.json()
    const pageCount = result.meta?.pageCount
    const transactions: PaystackTransaction[] = result.data
    if (result.status !== true || !Array.isArray(transactions) || !Number.isSafeInteger(pageCount) || pageCount < 0) {
      throw new Error('Unexpected Paystack transaction response')
    }

    for (const transaction of transactions) {
      if (transaction.domain !== mode) continue
      recordTransaction(totals, transaction)
      const created = transaction.created_at ?? transaction.createdAt
      const paid = transaction.paid_at ?? transaction.paidAt
      const date = (transaction.status === 'success' ? paid : undefined) ?? created
      const monthly = date ? monthlyTotals.get(lagosMonth(date)) : undefined
      if (monthly) recordTransaction(monthly, transaction)
      if (transaction.status !== 'success' || !(Number(transaction.amount) > 0)) continue
      const payment = readPayment(transaction)
      if (!payment) continue
      const serviceAmounts = amounts.get(payment.id) ?? new Set<number>()
      serviceAmounts.add(payment.cents)
      amounts.set(payment.id, serviceAmounts)
    }

    if (page >= pageCount) break
  }

  return {
    checkedAt: to,
    mode,
    totals,
    months,
    paidAmounts: Object.fromEntries(Array.from(amounts, ([id, cents]) => [id, Array.from(cents)])),
  }
}

export async function POST() {
  const secret = (process.env.PAYSTACK_STATUS_SECRET_KEY || process.env.PAYSTACK_SECRET_KEY)?.trim()
  const mode = secret?.startsWith('sk_live_') ? 'live' : secret?.startsWith('sk_test_') ? 'test' : null
  const headers = { 'Cache-Control': 'no-store' }
  if (!secret || !mode) return Response.json({ message: 'Paystack is unavailable.' }, { status: 503, headers })

  try {
    if (!snapshot || Date.now() - Date.parse(snapshot.checkedAt) >= CACHE_MS || snapshot.mode !== mode) {
      pending ??= loadSnapshot(secret, mode).then((result) => {
        snapshot = result
        return result
      }).finally(() => { pending = undefined })
      return Response.json(await pending, { headers })
    }
    return Response.json(snapshot, { headers })
  } catch {
    return Response.json({ message: 'Unable to refresh payment status from Paystack.' }, { status: 502, headers })
  }
}
