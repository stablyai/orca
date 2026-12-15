import type { UsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'

// Single-hue shades of Orca's theme chart blue, ordered with index 0 strongest (active account)
// and >=3:1 graphical contrast in both light and dark themes.
export const USAGE_ACCOUNT_CHART_STROKE = [
  'stroke-blue-600 dark:stroke-blue-500',
  'stroke-blue-500 dark:stroke-blue-200',
  'stroke-blue-900 dark:stroke-blue-600',
  'stroke-blue-700 dark:stroke-blue-300',
  'stroke-blue-950 dark:stroke-blue-400'
] as const

export const USAGE_ACCOUNT_CHART_DOT = [
  'bg-blue-600 dark:bg-blue-500',
  'bg-blue-500 dark:bg-blue-200',
  'bg-blue-900 dark:bg-blue-600',
  'bg-blue-700 dark:bg-blue-300',
  'bg-blue-950 dark:bg-blue-400'
] as const

export const USAGE_ACCOUNT_CHART_FILL = [
  'fill-blue-600 dark:fill-blue-500',
  'fill-blue-500 dark:fill-blue-200',
  'fill-blue-900 dark:fill-blue-600',
  'fill-blue-700 dark:fill-blue-300',
  'fill-blue-950 dark:fill-blue-400'
] as const

/** Put the active/selected account first so it always receives shade 0 (strongest). */
export function buildAccountColorOrder(
  accounts: readonly { id: string; active?: boolean }[]
): string[] {
  const active = accounts.filter((a) => a.active).map((a) => a.id)
  const rest = accounts.filter((a) => !a.active).map((a) => a.id)
  return [...active, ...rest]
}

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
  const valuesBySample = trend.samples.map(
    (sample) => new Map(sample.perAccount.map((a) => [a.id, a.value]))
  )
  return trend.accountOrder.map((acct, idx) => {
    const colorIndex = usageAccountColorIndex(acct.id, accountRowIds, idx)
    const dottedStart = trend.dottedOrigin?.perAccount.find((a) => a.id === acct.id)
    const firstValue = valuesBySample[0].get(acct.id)
    const dottedPoints: UsageTrendPoint[] =
      trend.dottedOrigin && dottedStart && firstValue !== undefined
        ? [
            { tMs: trend.dottedOrigin.tMs, value: dottedStart.value },
            { tMs: firstSolid.tMs, value: firstValue }
          ]
        : []
    // Without history the account's lone dot would just stack on Now; the pooled projection covers it.
    const solidPoints: UsageTrendPoint[] = acct.hasHistory
      ? trend.samples.flatMap((sample, i) => {
          const value = valuesBySample[i].get(acct.id)
          return value === undefined ? [] : [{ tMs: sample.tMs, value }]
        })
      : []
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

export type RingSegmentRange = {
  id: string
  startDeg: number
  endDeg: number
}

/** Map a point relative to the ring center (dx, dy) to the hit segment id, or null for center/empty track. */
export function findRingSegmentAtPoint(
  segments: readonly RingSegmentRange[],
  dx: number,
  dy: number,
  innerRadius: number,
  outerRadius: number
): string | null {
  const dist = Math.hypot(dx, dy)
  if (dist < innerRadius || dist > outerRadius || segments.length === 0) {
    return null
  }
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360
  for (const seg of segments) {
    if (seg.endDeg - seg.startDeg >= 359.9 || (deg >= seg.startDeg && deg <= seg.endDeg)) {
      return seg.id
    }
  }
  return null
}
