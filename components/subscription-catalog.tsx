'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { PaymentSnapshot } from '@/lib/payment-snapshot'
import {
  MIN_BILLING_DAYS,
  MIN_BILLING_MONTHS,
  MIN_BILLING_YEARS,
  buildScrambledInvoicePath,
  calculatePackageAmountUsd,
  clampBillingMonths,
  formatTermLabel,
  getBillingUnit,
  getMaxBillingUnits,
  getUnitUsd,
  isMonthlyAdjustable,
  managedServicePackages,
  type ManagedServicePackage,
} from '@/lib/subscriptions'

type FxState = { rate: number; source?: string } | null
const sortableColumns = [
  ['area', 'Area'],
  ['service', 'Service'],
  ['rate', 'Rate (USD)'],
  ['term', 'Term'],
  ['amount', 'Amount due (USD)'],
  ['status', 'Payment status'],
] as const
type SortKey = typeof sortableColumns[number][0]

interface ShareLinkState {
  service: ManagedServicePackage
  months: number
  amountUsd: number
  scrambledPath: string
  fullUrl: string
}

function formatUsd(amount: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount)
}

function formatNgn(amount: number) {
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(amount)
}

function formatGross(totals: Record<string, number>) {
  return Object.entries(totals).sort(([a], [b]) => a.localeCompare(b)).map(([currency, minor]) => {
    const formatter = new Intl.NumberFormat('en-NG', { style: 'currency', currency, currencyDisplay: 'code' })
    return formatter.format(minor / 100)
  }).join(' · ') || '—'
}

function grossUsdEquivalent(totals: Record<string, number>, usdToNgn?: number) {
  const currencies = Object.keys(totals)
  if (currencies.some((currency) => currency !== 'NGN' && currency !== 'USD')) return null
  if (totals.NGN && !usdToNgn) return null
  return ((totals.USD ?? 0) + (usdToNgn ? (totals.NGN ?? 0) / usdToNgn : 0)) / 100
}

const monthFormatter = new Intl.DateTimeFormat('en-NG', { month: 'short', year: 'numeric', timeZone: 'UTC' })

function ShareIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </svg>
  )
}

export default function SubscriptionCatalog() {
  const [email, setEmail] = useState('')
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState('all')
  const [minAmount, setMinAmount] = useState('')
  const [maxAmount, setMaxAmount] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; direction: 'ascending' | 'descending' } | null>(null)
  const [monthsByService, setMonthsByService] = useState<Record<string, number>>(() =>
    Object.fromEntries(managedServicePackages.map((item) => [item.id, item.termMonths]))
  )
  const [selectedPackage, setSelectedPackage] = useState<ManagedServicePackage | null>(null)
  const [shareState, setShareState] = useState<ShareLinkState | null>(null)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [fx, setFx] = useState<FxState>(null)
  const [payments, setPayments] = useState<PaymentSnapshot | null>(null)
  const [refreshingPayments, setRefreshingPayments] = useState(false)
  const [paymentError, setPaymentError] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ type: 'error' | 'info'; message: string } | null>(null)
  const [validation, setValidation] = useState<{ email: boolean; terms: boolean }>({ email: false, terms: false })
  const emailRef = useRef<HTMLInputElement>(null)
  const termsRef = useRef<HTMLInputElement>(null)
  const noticeDialogRef = useRef<HTMLDialogElement>(null)
  const detailsDialogRef = useRef<HTMLDialogElement>(null)
  const shareDialogRef = useRef<HTMLDialogElement>(null)
  const paymentStatsRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = noticeDialogRef.current
    if (notice && dialog && !dialog.open) dialog.showModal()
  }, [notice])

  useEffect(() => {
    const dialog = detailsDialogRef.current
    if (selectedPackage && dialog && !dialog.open) dialog.showModal()
  }, [selectedPackage])

  useEffect(() => {
    const dialog = shareDialogRef.current
    if (shareState && dialog && !dialog.open) dialog.showModal()
  }, [shareState])

  function getSelectedMonths(service: ManagedServicePackage): number {
    return clampBillingMonths(service, monthsByService[service.id])
  }

  async function refreshPayments() {
    setRefreshingPayments(true)
    setPaymentError('')
    try {
      const response = await fetch('/api/paystack/subscriptions/status', { method: 'POST' })
      if (!response.ok) throw new Error()
      setPayments(await response.json() as PaymentSnapshot)
    } catch {
      setPaymentError('Payment refresh failed. Try again.')
    } finally {
      setRefreshingPayments(false)
    }
  }

  function isPaymentCompleted(service: ManagedServicePackage, amountUsd: number) {
    return payments?.paidAmounts[service.id]?.includes(Math.round(amountUsd * 100)) ?? false
  }

  function updateServiceMonths(service: ManagedServicePackage, delta: number) {
    if (!isMonthlyAdjustable(service)) return
    setMonthsByService((prev) => {
      const current = clampBillingMonths(service, prev[service.id])
      const next = clampBillingMonths(service, current + delta)
      return { ...prev, [service.id]: next }
    })
  }

  function closePackageDetails() {
    detailsDialogRef.current?.close()
    setSelectedPackage(null)
  }

  function closeShareDialog() {
    shareDialogRef.current?.close()
    setShareState(null)
    setCopiedUrl(false)
  }

  async function copyPaymentUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedUrl(true)
    } catch {
      setCopiedUrl(false)
    }
  }

  function openShareDialog(service: ManagedServicePackage) {
    const months = getSelectedMonths(service)
    const amountUsd = calculatePackageAmountUsd(service, months)
    const scrambledPath = buildScrambledInvoicePath(service, months, email)
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const fullUrl = `${origin}${scrambledPath}`
    setCopiedUrl(false)
    setShareState({
      service,
      months,
      amountUsd,
      scrambledPath,
      fullUrl,
    })
    void copyPaymentUrl(fullUrl)
  }

  async function handleNativeShare(state: ShareLinkState) {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return
    try {
      await navigator.share({
        title: `${state.service.name} — Render Services Payments`,
        text: `Payment link for ${state.service.name} (${formatTermLabel(state.service, state.months)} · ${formatUsd(state.amountUsd)})`,
        url: state.fullUrl,
      })
    } catch {
      // User cancelled native share sheet
    }
  }

  function closeNotice() {
    noticeDialogRef.current?.close()
    setNotice(null)
    requestAnimationFrame(() => {
      if (validation.email) emailRef.current?.focus()
      else if (validation.terms) termsRef.current?.focus()
      setValidation({ email: false, terms: false })
    })
  }

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/fx', { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => {
        const rate = Number(data?.rate)
        if (Number.isFinite(rate) && rate > 0) setFx({ rate, source: data?.source })
      })
      .catch(() => setFx(null))
    return () => controller.abort()
  }, [])

  const categories = useMemo(() => ['All', ...new Set(managedServicePackages.map((item) => item.category))], [])
  const query = search.trim().toLowerCase()
  const invalidRange = minAmount !== '' && maxAmount !== '' && Number(minAmount) > Number(maxAmount)
  const visiblePackages = managedServicePackages.map((service) => {
    const units = getSelectedMonths(service)
    const unit = getBillingUnit(service)
    const amountUsd = calculatePackageAmountUsd(service, units)
    const completed = amountUsd > 0 && isPaymentCompleted(service, amountUsd)
    const status = amountUsd <= 0 ? 'No checkout' : !payments ? 'Not checked' :
      completed ? (payments.mode === 'test' ? 'Test completed' : 'Completed') : 'No match'
    const values = {
      area: service.category,
      service: service.name,
      rate: getUnitUsd(service),
      term: units * (unit === 'year' ? 365 : unit === 'month' ? 30 : 1),
      amount: amountUsd,
      status,
    }
    return { service, units, unit, amountUsd, completed, status, values }
  }).filter(({ service, amountUsd, status }) => {
    const searchableText = `${service.name} ${service.id} ${service.checkoutName} ${service.description} ${service.category} ${service.highlights.join(' ')}`.toLowerCase()
    return !invalidRange &&
      (categoryFilter === 'All' || service.category === categoryFilter) &&
      (statusFilter === 'all' || status === statusFilter) &&
      (minAmount === '' || amountUsd >= Number(minAmount)) &&
      (maxAmount === '' || amountUsd <= Number(maxAmount)) &&
      searchableText.includes(query)
  })
  if (sort) {
    visiblePackages.sort((a, b) => {
      const left = a.values[sort.key]
      const right = b.values[sort.key]
      if (left === null || right === null) return Number(left === null) - Number(right === null)
      const order = typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), undefined, { numeric: true })
      return sort.direction === 'ascending' ? order : -order
    })
  }
  const visibleTotal = visiblePackages.reduce((sum, row) => sum + row.amountUsd, 0)
  const visibleCompleted = visiblePackages.filter((row) => row.completed).length
  const paymentStats = categories.map((area) => {
    const services = managedServicePackages.filter((service) => area === 'All' || service.category === area)
    const billable = services.filter((service) => calculatePackageAmountUsd(service, getSelectedMonths(service)) > 0)
    const completed = billable.filter((service) =>
      isPaymentCompleted(service, calculatePackageAmountUsd(service, getSelectedMonths(service)))
    ).length
    return { area, completed, billable: billable.length, notApplicable: services.length - billable.length }
  })
  // Count each full service once even when it also has split-payment entries.
  const expectedUsd = managedServicePackages.reduce((total, service) => {
    if (service.installmentOf || /^(frontend-tier-|frontend-mini$|aws-s3-storage-h[12]$)/.test(service.id)) return total
    return total + calculatePackageAmountUsd(service, getSelectedMonths(service))
  }, 0)
  const outcomes = payments?.totals
  const grossUsd = outcomes ? grossUsdEquivalent(outcomes.grossMinor, fx?.rate) : null
  const totalAttempts = outcomes ? outcomes.successful + outcomes.failed + outcomes.abandoned + outcomes.other : null
  const fxSource = fx?.source === 'live' ? 'Primary rate' : fx?.source === 'backup' ? 'Backup rate' : 'Fallback rate'
  const decided = outcomes ? outcomes.successful + outcomes.failed : 0
  const maxMonthlyAttempts = Math.max(1, ...(payments?.months.map((month) =>
    month.successful + month.failed + month.abandoned + month.other) ?? []))
  const lastPaymentCheck = payments
    ? new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(new Date(payments.checkedAt))
    : null

  async function startCheckout(service: ManagedServicePackage, event?: { preventDefault: () => void }) {
    event?.preventDefault()
    setNotice(null)
    const normalizedEmail = (service.checkoutEmail || email).trim()
    const emailMissing = !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
    const termsMissing = !accepted
    setValidation({ email: emailMissing, terms: termsMissing })
    if (emailMissing || termsMissing) {
      const message =
        emailMissing && termsMissing
          ? 'Enter your customer email and confirm the third-party management and payment terms to continue.'
          : emailMissing
            ? 'Enter a valid customer email to continue to Paystack.'
            : 'Confirm the third-party management and payment terms to continue.'
      setNotice({ type: 'error', message })
      if (emailMissing) emailRef.current?.focus()
      else termsRef.current?.focus()
      return
    }

    const months = getSelectedMonths(service)
    setLoadingId(service.id)
    try {
      const response = await fetch('/api/paystack/subscriptions/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, packageId: service.id, months, termsAccepted: accepted }),
      })
      const result = await response.json()
      if (!response.ok || !result?.success || typeof result?.access_code !== 'string') {
        throw new Error(result?.message || 'We could not start Paystack checkout. Please try again.')
      }
      const { default: Paystack } = await import('@paystack/inline-js')
      new Paystack().resumeTransaction(result.access_code)
      setLoadingId(null)
    } catch (error) {
      setNotice({ type: 'error', message: error instanceof Error ? error.message : 'Checkout could not be started. Please try again.' })
      setLoadingId(null)
    }
  }

  const selectedMonths = selectedPackage ? getSelectedMonths(selectedPackage) : 0
  const selectedUnit = selectedPackage ? getBillingUnit(selectedPackage) : 'month'
  const selectedUnitUsd = selectedPackage ? getUnitUsd(selectedPackage) : null
  const selectedMinUnits =
    selectedUnit === 'day' ? MIN_BILLING_DAYS : selectedUnit === 'year' ? MIN_BILLING_YEARS : MIN_BILLING_MONTHS
  const selectedMaxUnits = selectedPackage ? getMaxBillingUnits(selectedPackage) : 60
  const selectedAmountUsd = selectedPackage ? calculatePackageAmountUsd(selectedPackage, selectedMonths) : 0
  const selectedIsBillable = Boolean(
    selectedPackage && !selectedPackage.inquiryOnly && selectedPackage.billable !== false && selectedAmountUsd > 0
  )

  return (
    <main className="subscription-page">
      <header className="subscription-header">
        <a className="company-brand" href="/subscriptions" aria-label="Render Services Payments home">
          <span className="brand-mark" aria-hidden="true">R</span>
          <span>Render Services Payments<small>Managed cloud services</small></span>
        </a>
        <a className="header-contact" href="mailto:support@render.com">Questions? Contact us</a>
      </header>

      <section className="subscription-hero">
        <p className="eyebrow">Third-party subscription management</p>
        <h1>Technology services, managed around your business.</h1>
        <p className="hero-copy">Browse infrastructure plans, communication services and development work. Choose the number of months you need for auto-calculated pricing, or share a direct payment link.</p>
        <div className="provider-disclosure">
          <strong>Who you are paying</strong>
          <p>Payments are made to Render Services Payments for the selected software or technology service. For infrastructure plans, we arrange and manage the listed third-party services on your company’s behalf. Render is one of the infrastructure providers; this is not the Render website or an official Render checkout.</p>
        </div>
      </section>

      <section className="checkout-details" aria-labelledby="checkout-heading">
        <div>
          <p className="eyebrow">Before you choose</p>
          <h2 id="checkout-heading">Use your billing email</h2>
          <p>Paystack will use this email for payment records and receipts. Custom project enquiries can be sent through WhatsApp or by phone.</p>
        </div>
        <label className="email-field">
          <span>Customer email</span>
          <input ref={emailRef} type="email" autoComplete="email" inputMode="email" placeholder="you@company.com" value={email} aria-invalid={validation.email} onChange={(event) => { setEmail(event.target.value); setValidation((state) => ({ ...state, email: false })) }} required />
        </label>
      </section>

      <section className="package-list" aria-label="Available managed service packages">
        <div className="catalog-toolbar">
          <label className="catalog-search">
            <span>Search services</span>
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by service or feature" />
          </label>
          <label className="catalog-filter">
            <span>Filter by area</span>
            <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
              {categories.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          </label>
          <label className="catalog-filter">
            <span>Payment status</span>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All statuses</option>
              <option>Completed</option>
              <option>Test completed</option>
              <option>No match</option>
              <option>Not checked</option>
              <option>No checkout</option>
            </select>
          </label>
          <label className="catalog-filter catalog-amount-filter">
            <span>Min due (USD)</span>
            <input type="number" min="0" step="0.01" value={minAmount} onChange={(event) => setMinAmount(event.target.value)} aria-invalid={invalidRange} />
          </label>
          <label className="catalog-filter catalog-amount-filter">
            <span>Max due (USD)</span>
            <input type="number" min="0" step="0.01" value={maxAmount} onChange={(event) => setMaxAmount(event.target.value)} aria-invalid={invalidRange} />
          </label>
          <button type="button" className="share-row-btn catalog-reset" onClick={() => {
            setSearch('')
            setCategoryFilter('All')
            setStatusFilter('all')
            setMinAmount('')
            setMaxAmount('')
            setSort(null)
          }}>Reset table view</button>
        </div>
        <div className="catalog-payment-actions">
          <button type="button" className="share-row-btn" onClick={refreshPayments} disabled={refreshingPayments}>
            {refreshingPayments ? 'Checking payments…' : 'Refresh payments'}
          </button>
          <button type="button" className="share-row-btn" aria-haspopup="dialog" onClick={() => paymentStatsRef.current?.showModal()}>
            Payment analytics
          </button>
          <span className="catalog-payment-message" role="status">
            {paymentError && `${paymentError} `}
            {lastPaymentCheck ? `Last checked ${lastPaymentCheck} WAT · ${payments?.mode === 'test' ? 'Test mode' : 'Live mode'}` : 'Payments have not been checked.'}
          </span>
        </div>
        <p className="catalog-filter-summary" aria-live="polite">
          {invalidRange ? 'Minimum amount must be at or below the maximum.' : (
            <>Showing <strong>{visiblePackages.length} of {managedServicePackages.length}</strong> services
              {' · '}Listed total <strong>{formatUsd(visibleTotal)}</strong>
              {payments && <> {' · '}{payments.mode === 'test' ? 'Test completed' : 'Completed'} <strong>{visibleCompleted}</strong></>}
            </>
          )}
        </p>
        <div className="package-table-wrap">
          <table className="package-table">
            <thead>
              <tr>
                {sortableColumns.map(([key, label]) => (
                  <th key={key} scope="col" aria-sort={sort?.key === key ? sort.direction : undefined}>
                    <button type="button" className="catalog-sort-btn" onClick={() => setSort({
                      key,
                      direction: sort?.key === key && sort.direction === 'ascending' ? 'descending' : 'ascending',
                    })}>
                      {label} <span aria-hidden="true">{sort?.key === key ? (sort.direction === 'ascending' ? '↑' : '↓') : '↕'}</span>
                    </button>
                  </th>
                ))}
                <th scope="col">Share link</th>
              </tr>
            </thead>
            <tbody>
              {visiblePackages.map(({ service, unit, units, amountUsd, completed, status, values }) => {
                const unitUsd = values.rate
                const adjustable = isMonthlyAdjustable(service)
                const minUnits = unit === 'day' ? MIN_BILLING_DAYS : unit === 'year' ? MIN_BILLING_YEARS : MIN_BILLING_MONTHS
                const maxUnits = getMaxBillingUnits(service)
                const canShare = amountUsd > 0
                const openDetails = () => setSelectedPackage(service)
                const shortUnitLabel = unit === 'day'
                  ? (units === 1 ? 'day' : 'days')
                  : unit === 'year'
                    ? (units === 1 ? 'yr' : 'yrs')
                    : (units === 1 ? 'mo' : 'mos')
                const rateSuffix = unit === 'day' ? 'day' : unit === 'year' ? 'yr' : 'mo'
                const unitPluralAria = unit === 'day' ? 'days' : unit === 'year' ? 'years' : 'months'
                return (
                  <tr
                    key={service.id}
                    className="package-row"
                    tabIndex={0}
                    role="button"
                    aria-haspopup="dialog"
                    aria-label={`View details for ${service.name}`}
                    onClick={openDetails}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        openDetails()
                      }
                    }}
                  >
                    <td><span className="table-category">{service.category}</span></td>
                    <td className="service-cell">
                      <strong>{service.name}</strong>
                    </td>
                    <td>{service.inquiryOnly ? 'Custom quote' : unitUsd === null ? '—' : unitUsd === 0 ? 'Included' : `${formatUsd(unitUsd)} / ${rateSuffix}`}</td>
                    <td onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                      {adjustable ? (
                        <div className="month-stepper" aria-label={`Select ${unitPluralAria} for ${service.name}`}>
                          <button
                            type="button"
                            className="month-stepper-btn"
                            aria-label={`Decrease ${unitPluralAria} for ${service.name}`}
                            disabled={units <= minUnits}
                            onClick={() => updateServiceMonths(service, -1)}
                          >
                            −
                          </button>
                          <span className="month-stepper-value">
                            {units} {shortUnitLabel}
                          </span>
                          <button
                            type="button"
                            className="month-stepper-btn"
                            aria-label={`Increase ${unitPluralAria} for ${service.name}`}
                            disabled={units >= maxUnits}
                            onClick={() => updateServiceMonths(service, 1)}
                          >
                            +
                          </button>
                        </div>
                      ) : (
                        <span>{service.termLabel}</span>
                      )}
                    </td>
                    <td className="amount-cell">{service.inquiryOnly ? 'Custom quote' : amountUsd === 0 ? 'Included' : formatUsd(amountUsd)}</td>
                    <td>
                      <span className={completed ? 'catalog-payment-status is-completed' : 'catalog-payment-status'}>
                        {status}
                      </span>
                    </td>
                    <td onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                      {canShare ? (
                        <button
                          type="button"
                          className="share-row-btn"
                          aria-label={`Share payment link for ${service.name}`}
                          onClick={() => openShareDialog(service)}
                        >
                          <ShareIcon />
                          <span>Share</span>
                        </button>
                      ) : (
                        <span className="share-unavailable">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
              {visiblePackages.length === 0 && <tr><td className="empty-table" colSpan={7}>No services match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="catalog-note">Use the + and − controls to select your desired number of months and auto-calculate pricing. Click Share to generate a direct payment link, or select a row to see full details and NGN estimates.</p>
      </section>

      <section className="payment-terms" aria-label="Payment terms">
        <label className="terms-check">
          <input ref={termsRef} type="checkbox" checked={accepted} aria-invalid={validation.terms} onChange={(event) => { setAccepted(event.target.checked); setValidation((state) => ({ ...state, terms: false })) }} />
          <span>I am authorized to request this service for my company. I understand that the displayed amount is a one-time payment for the listed service or term and does not automatically renew. Custom development and support work is scoped and quoted separately.</span>
        </label>
        <p>Paystack opens in a secure checkout window. Choose card or bank transfer. Payments cover the term shown and do not automatically renew.</p>
      </section>

      <footer className="subscription-footer">
        <p>Render Services Payments · CAC RC 7445956 · Umuahia, Nigeria</p>
        <p>Questions about a package? <a href="mailto:support@render.com">Contact the management team</a></p>
      </footer>

      <dialog ref={paymentStatsRef} className="checkout-dialog payment-stats-dialog" aria-labelledby="payment-stats-title">
        <div className="details-dialog-heading">
          <h2 id="payment-stats-title">Payment analytics</h2>
          <form method="dialog"><button className="share-row-btn" type="submit" autoFocus>Close</button></form>
        </div>
        <p>
          {payments ? `${payments.mode === 'test' ? 'Test' : 'Live'} Paystack results checked ${lastPaymentCheck} WAT. ` : 'Use Refresh payments to check Paystack. '}
          Completion is based on a successful transaction with the same service ID and selected USD amount.
        </p>
        <dl className="payment-metrics">
          <div><dt>{payments?.mode === 'test' ? 'Test Total Gross Amount collected' : 'Total Gross Amount collected'}</dt><dd>{outcomes ? formatGross(outcomes.grossMinor) : '—'}</dd></div>
          <div><dt>Gross collected · Est. USD</dt><dd>{grossUsd === null ? '—' : formatUsd(grossUsd)}</dd></div>
          <div><dt>USD to NGN exchange rate</dt><dd>{fx ? `$1 = ${formatNgn(fx.rate)}` : 'Unavailable'}{fx && <small className="payment-fx-source">{fxSource}</small>}</dd></div>
          <div><dt>Expected catalog income</dt><dd>{formatUsd(expectedUsd)}</dd></div>
          <div><dt>Avg. successful payment · Est. USD</dt><dd>{grossUsd !== null && outcomes?.successful ? formatUsd(grossUsd / outcomes.successful) : '—'}</dd></div>
          <div><dt>Total transactions</dt><dd>{totalAttempts ?? '—'}</dd></div>
          <div><dt>Successful transactions</dt><dd>{outcomes?.successful ?? '—'}</dd></div>
          <div><dt>Failed transactions</dt><dd>{outcomes?.failed ?? '—'}</dd></div>
          <div><dt>Abandoned transactions</dt><dd>{outcomes?.abandoned ?? '—'}</dd></div>
          <div><dt>Other statuses</dt><dd>{outcomes?.other ?? '—'}</dd></div>
          <div><dt>Pass rate</dt><dd>{outcomes && decided > 0 ? `${(100 * outcomes.successful / decided).toFixed(1)}%` : '—'}</dd></div>
        </dl>
        <p className="payment-analytics-note">
          Gross collections cover successful Paystack transactions before fees and refund adjustments.
          USD estimates use the exchange rate shown for NGN collections across all months. USD charges are included at face value.
          A dash indicates the estimate is unavailable when rates are missing or other currencies are present.
          Expected income uses selected catalog terms and counts full services once across split-payment entries.
          Pass rate uses successful and failed transactions.
        </p>
        {payments && (
          <section aria-labelledby="payment-trend-title">
            <h3 id="payment-trend-title">Last 6 months</h3>
            <p className="payment-analytics-note">Months are in WAT. Successes use the paid date when available. Other outcomes use the created date.</p>
            <div className="package-table-wrap">
              <table className="package-table payment-stats-table">
                <thead><tr><th scope="col">Month</th><th scope="col">Activity</th><th scope="col">Passed</th><th scope="col">Failed</th><th scope="col">Abandoned</th><th scope="col">Other</th><th scope="col">Gross collected</th><th scope="col">Est. USD</th></tr></thead>
                <tbody>
                  {payments.months.map((month) => {
                    const monthlyUsd = grossUsdEquivalent(month.grossMinor, fx?.rate)
                    return (
                      <tr key={month.month}>
                        <th scope="row">{monthFormatter.format(new Date(`${month.month}-01T00:00:00Z`))}</th>
                        <td>
                          <div className="payment-trend-bar" aria-hidden="true">
                            <span style={{ width: `${100 * month.successful / maxMonthlyAttempts}%` }} />
                            <span style={{ width: `${100 * month.failed / maxMonthlyAttempts}%` }} />
                            <span style={{ width: `${100 * (month.abandoned + month.other) / maxMonthlyAttempts}%` }} />
                          </div>
                        </td>
                        <td>{month.successful}</td><td>{month.failed}</td><td>{month.abandoned}</td><td>{month.other}</td><td>{formatGross(month.grossMinor)}</td>
                        <td>{monthlyUsd === null ? '—' : formatUsd(monthlyUsd)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
        <h3>Catalog completion by area</h3>
        <div className="package-table-wrap">
          <table className="package-table payment-stats-table">
            <thead>
              <tr><th scope="col">Area</th><th scope="col">Billable</th><th scope="col">Completed</th><th scope="col">{payments ? 'No match' : 'Not checked'}</th><th scope="col">No checkout</th></tr>
            </thead>
            <tbody>
              {paymentStats.map(({ area, completed, billable, notApplicable }) => (
                <tr key={area}><th scope="row">{area}</th><td>{billable}</td><td>{payments ? completed : '—'}</td><td>{billable - completed}</td><td>{notApplicable}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </dialog>

      {notice && (
        <dialog
          ref={noticeDialogRef}
          className="checkout-dialog"
          aria-labelledby="checkout-dialog-title"
          onCancel={(event) => { event.preventDefault(); closeNotice() }}
          onClose={() => {
            setNotice(null)
            requestAnimationFrame(() => {
              if (validation.email) emailRef.current?.focus()
              else if (validation.terms) termsRef.current?.focus()
              setValidation({ email: false, terms: false })
            })
          }}
        >
          <p className="eyebrow">{notice.type === 'error' ? 'Action needed' : 'Checkout update'}</p>
          <h2 id="checkout-dialog-title">{validation.email || validation.terms ? 'Check your details' : 'Checkout update'}</h2>
          <p>{notice.message}</p>
          <button className="checkout-button" type="button" onClick={closeNotice} autoFocus>Close</button>
        </dialog>
      )}

      {selectedPackage && (
        <dialog
          ref={detailsDialogRef}
          className="checkout-dialog package-details-dialog"
          aria-labelledby="package-details-title"
          onCancel={(event) => { event.preventDefault(); closePackageDetails() }}
          onClose={() => setSelectedPackage(null)}
        >
          <div className="details-dialog-heading">
            <div>
              <p className="eyebrow">{selectedPackage.category}</p>
              <h2 id="package-details-title">{selectedPackage.name}</h2>
            </div>
            <button className="dialog-close" type="button" onClick={closePackageDetails}>Close</button>
          </div>
          <p className="package-details-description">{selectedPackage.description}</p>
          <ul className="package-details-list">
            {selectedPackage.highlights.map((item) => <li key={item}>{item}</li>)}
          </ul>
          <dl className="package-details-pricing">
            <div>
              <dt>{selectedUnit === 'day' ? 'Daily rate' : selectedUnit === 'year' ? 'Yearly rate' : 'Monthly rate'}</dt>
              <dd>{selectedPackage.inquiryOnly ? 'Custom quote' : selectedUnitUsd === null ? 'One-time fee' : selectedUnitUsd === 0 ? 'Included' : `${formatUsd(selectedUnitUsd)} / ${selectedUnit}`}</dd>
            </div>
            <div>
              <dt>Term</dt>
              <dd>
                {isMonthlyAdjustable(selectedPackage) ? (
                  <div className="month-stepper month-stepper-dialog">
                    <button
                      type="button"
                      className="month-stepper-btn"
                      aria-label={`Decrease ${selectedUnit === 'day' ? 'days' : selectedUnit === 'year' ? 'years' : 'months'} for ${selectedPackage.name}`}
                      disabled={selectedMonths <= selectedMinUnits}
                      onClick={() => updateServiceMonths(selectedPackage, -1)}
                    >
                      −
                    </button>
                    <span className="month-stepper-value">{formatTermLabel(selectedPackage, selectedMonths)}</span>
                    <button
                      type="button"
                      className="month-stepper-btn"
                      aria-label={`Increase ${selectedUnit === 'day' ? 'days' : selectedUnit === 'year' ? 'years' : 'months'} for ${selectedPackage.name}`}
                      disabled={selectedMonths >= selectedMaxUnits}
                      onClick={() => updateServiceMonths(selectedPackage, 1)}
                    >
                      +
                    </button>
                  </div>
                ) : (
                  selectedPackage.termLabel
                )}
              </dd>
            </div>
            <div>
              <dt>Amount due</dt>
              <dd>{selectedPackage.inquiryOnly ? 'Custom quote' : selectedAmountUsd === 0 ? 'Included' : formatUsd(selectedAmountUsd)}</dd>
            </div>
            {!selectedPackage.inquiryOnly && selectedAmountUsd > 0 && (
              <div>
                <dt>Estimated NGN</dt>
                <dd>{fx ? formatNgn(selectedAmountUsd * fx.rate) : 'Calculated at checkout'}</dd>
              </div>
            )}
            {selectedPackage.checkoutEmail && (
              <div>
                <dt>Checkout email</dt>
                <dd>{selectedPackage.checkoutEmail}</dd>
              </div>
            )}
          </dl>
          {selectedPackage.inquiryOnly ? (
            <div className="custom-service-actions">
              <p>Tell us what you need. We’ll discuss the scope and provide a quote before work begins.</p>
              <a className="checkout-button custom-contact-button" href={`https://wa.me/2349038317102?text=${encodeURIComponent(`Hi, I would like a quote for ${selectedPackage.name}.`)}`} target="_blank" rel="noreferrer">Discuss on WhatsApp</a>
              <a className="call-link" href="tel:+2349038317102">Call 09038337102</a>
            </div>
          ) : !selectedIsBillable ? (
            <p className="included-notice">This item is included at no additional charge in the supplied estimate.</p>
          ) : (
            <div className="details-actions-row">
              <button
                className="checkout-button details-checkout-button"
                type="button"
                disabled={loadingId !== null}
                onClick={() => {
                  const service = selectedPackage
                  closePackageDetails()
                  void startCheckout(service)
                }}
              >
                {loadingId === selectedPackage.id ? 'Opening Paystack…' : 'Continue to Paystack'}
              </button>
              <button
                className="share-secondary-button"
                type="button"
                onClick={() => {
                  const service = selectedPackage
                  closePackageDetails()
                  openShareDialog(service)
                }}
              >
                <ShareIcon />
                <span>Share payment link</span>
              </button>
            </div>
          )}
        </dialog>
      )}

      {shareState && (
        <dialog
          ref={shareDialogRef}
          className="checkout-dialog share-dialog"
          aria-labelledby="share-dialog-title"
          onCancel={(event) => { event.preventDefault(); closeShareDialog() }}
          onClose={() => { setShareState(null); setCopiedUrl(false) }}
        >
          <div className="details-dialog-heading">
            <div>
              <p className="eyebrow">Payment link ready</p>
              <h2 id="share-dialog-title">{shareState.service.name}</h2>
            </div>
            <button className="dialog-close" type="button" onClick={closeShareDialog}>Close</button>
          </div>
          <p className="share-summary">
            <strong>{formatUsd(shareState.amountUsd)}</strong> · {formatTermLabel(shareState.service, shareState.months)}
            {fx ? ` (≈ ${formatNgn(shareState.amountUsd * fx.rate)})` : ''}
          </p>
          <label className="share-link-field">
            <span>Invoice payment URL</span>
            <input
              type="text"
              readOnly
              value={shareState.fullUrl}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          {copiedUrl && <p className="share-copied-badge" role="status">Payment link copied to clipboard.</p>}
          <div className="share-actions-grid">
            <button
              type="button"
              className="checkout-button"
              onClick={() => void copyPaymentUrl(shareState.fullUrl)}
            >
              {copiedUrl ? 'Copied Link' : 'Copy Link'}
            </button>
            <a
              className="share-secondary-button"
              href={shareState.scrambledPath}
              target="_blank"
              rel="noreferrer"
            >
              Open Payment Page
            </a>
            <a
              className="share-secondary-button"
              href={`https://wa.me/?text=${encodeURIComponent(`Payment link for ${shareState.service.name} (${formatTermLabel(shareState.service, shareState.months)} · ${formatUsd(shareState.amountUsd)}): ${shareState.fullUrl}`)}`}
              target="_blank"
              rel="noreferrer"
            >
              Send via WhatsApp
            </a>
            {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
              <button
                type="button"
                className="share-secondary-button"
                onClick={() => void handleNativeShare(shareState)}
              >
                More Share Options
              </button>
            )}
          </div>
        </dialog>
      )}
    </main>
  )
}
