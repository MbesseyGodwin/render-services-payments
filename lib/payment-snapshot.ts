export type PaymentTotals = {
  successful: number
  failed: number
  abandoned: number
  other: number
  grossMinor: Record<string, number>
}

export type PaymentSnapshot = {
  checkedAt: string
  mode: 'live' | 'test'
  paidAmounts: Record<string, number[]>
  totals: PaymentTotals
  months: Array<PaymentTotals & { month: string }>
}
