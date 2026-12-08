import type { UsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'

export const USAGE_ACCOUNT_CHART_STROKE = [
  'stroke-blue-500 dark:stroke-blue-400',
  'stroke-emerald-600 dark:stroke-emerald-400',
  'stroke-violet-500 dark:stroke-violet-400',
  'stroke-amber-500 dark:stroke-amber-400',
  'stroke-rose-500 dark:stroke-rose-400'
] as const

export const USAGE_ACCOUNT_CHART_DOT = [
  'bg-blue-500 dark:bg-blue-400',
  'bg-emerald-600 dark:bg-emerald-400',
  'bg-violet-500 dark:bg-violet-400',
  'bg-amber-500 dark:bg-amber-400',
  'bg-rose-500 dark:bg-rose-400'
] as const

export const USAGE_ACCOUNT_CHART_FILL = [
  'fill-blue-500 dark:fill-blue-400',
  'fill-emerald-600 dark:fill-emerald-400',
  'fill-violet-500 dark:fill-violet-400',
  'fill-amber-500 dark:fill-amber-400',
  'fill-rose-500 dark:fill-rose-400'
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
