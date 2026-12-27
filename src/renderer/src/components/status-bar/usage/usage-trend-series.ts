import type { UsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'

// Five fixed hues, 3:1 or better on Orca's light and dark surfaces and away from the green, yellow and
// red of usage states; index 0 is the active account.
export const USAGE_ACCOUNT_CHART_STROKE = [
  'stroke-blue-500',
  'stroke-pink-500 dark:stroke-pink-400',
  'stroke-teal-800 dark:stroke-teal-600',
  'stroke-orange-800 dark:stroke-amber-600',
  'stroke-purple-700 dark:stroke-purple-300'
] as const

export const USAGE_ACCOUNT_CHART_DOT = [
  'bg-blue-500',
  'bg-pink-500 dark:bg-pink-400',
  'bg-teal-800 dark:bg-teal-600',
  'bg-orange-800 dark:bg-amber-600',
  'bg-purple-700 dark:bg-purple-300'
] as const

export const USAGE_ACCOUNT_CHART_FILL = [
  'fill-blue-500',
  'fill-pink-500 dark:fill-pink-400',
  'fill-teal-800 dark:fill-teal-600',
  'fill-orange-800 dark:fill-amber-600',
  'fill-purple-700 dark:fill-purple-300'
] as const

/** Put the active/selected account first so it always receives color 0. */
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

/** Build per-account Trend lines from each account's own samples, in the account row color order. */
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
  const valuesBySample = trend.samples.map(
    (sample) => new Map(sample.perAccount.map((a) => [a.id, a.value]))
  )
  return trend.accountOrder.map((acct, idx) => {
    const colorIndex = usageAccountColorIndex(acct.id, accountRowIds, idx)
    // Without history the account's line would be a lone dot stacked on Now.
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
