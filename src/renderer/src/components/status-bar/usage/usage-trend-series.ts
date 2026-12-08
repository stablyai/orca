import type { UsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'

export const USAGE_ACCOUNT_CHART_STROKE = [
  'stroke-chart-1',
  'stroke-chart-2',
  'stroke-chart-3',
  'stroke-chart-4',
  'stroke-chart-5'
] as const

export const USAGE_ACCOUNT_CHART_DOT = [
  'bg-chart-1',
  'bg-chart-2',
  'bg-chart-3',
  'bg-chart-4',
  'bg-chart-5'
] as const

export type UsageTrendPoint = {
  tMs: number
  value: number
}

export type UsageTrendAccountLine = {
  id: string
  label: string
  colorIndex: number
  strokeClass: (typeof USAGE_ACCOUNT_CHART_STROKE)[number]
  dotClass: (typeof USAGE_ACCOUNT_CHART_DOT)[number]
  dottedPoints: readonly UsageTrendPoint[]
  solidPoints: readonly UsageTrendPoint[]
}

export function usageAccountColorIndex(
  accountId: string,
  accountRowIds: readonly string[],
  fallbackIndex: number
): number {
  const rowIndex = accountRowIds.indexOf(accountId)
  const index = rowIndex !== -1 ? rowIndex : fallbackIndex
  return (
    ((index % USAGE_ACCOUNT_CHART_STROKE.length) + USAGE_ACCOUNT_CHART_STROKE.length) %
    USAGE_ACCOUNT_CHART_STROKE.length
  )
}

/** Build per-account Trend lines (never projected) aligned to the account row color order. */
export function buildUsageTrendAccountLines(
  trend: UsageWindowTrend,
  accountRowIds: readonly string[] = trend.accountOrder.map((a) => a.id)
): UsageTrendAccountLine[] {
  if (
    (accountRowIds.length <= 1 && trend.accountOrder.length <= 1) ||
    trend.accountOrder.length === 0 ||
    trend.samples.length === 0
  ) {
    return []
  }
  const firstSolid = trend.samples[0]
  return trend.accountOrder.map((acct, idx) => {
    const colorIndex = usageAccountColorIndex(acct.id, accountRowIds, idx)
    const dottedStart = trend.dottedOrigin?.perAccount.find((a) => a.id === acct.id)
    const firstValue = firstSolid.perAccount.find((a) => a.id === acct.id)
    const dottedPoints: UsageTrendPoint[] =
      trend.dottedOrigin && dottedStart && firstValue
        ? [
            { tMs: trend.dottedOrigin.tMs, value: dottedStart.value },
            { tMs: firstSolid.tMs, value: firstValue.value }
          ]
        : []
    const solidPoints: UsageTrendPoint[] = trend.samples.flatMap((sample) => {
      const entry = sample.perAccount.find((a) => a.id === acct.id)
      return entry ? [{ tMs: sample.tMs, value: entry.value }] : []
    })
    return {
      id: acct.id,
      label: acct.label,
      colorIndex,
      strokeClass: USAGE_ACCOUNT_CHART_STROKE[colorIndex],
      dotClass: USAGE_ACCOUNT_CHART_DOT[colorIndex],
      dottedPoints,
      solidPoints
    }
  })
}
