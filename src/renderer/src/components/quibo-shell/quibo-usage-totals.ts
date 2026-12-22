import type {
  QuiboUsageGroup,
  QuiboUsageGrouping,
  QuiboUsageReady
} from '../../../../shared/quibo/control-room-types'

export type QuiboUsagePeriod = 'this-week' | 'four-weeks' | 'twelve-weeks' | 'all'

const DAY_MS = 86_400_000

/** Whole weeks from Monday 00:00 UTC, as the engine groups them. Undefined means everything. */
export function usagePeriodStart(period: QuiboUsagePeriod, now: Date): string | undefined {
  if (period === 'all') {
    return undefined
  }
  const daysSinceMonday = (now.getUTCDay() + 6) % 7
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const earlierWeeks = { 'this-week': 0, 'four-weeks': 3, 'twelve-weeks': 11 }[period]
  return new Date(today - (daysSinceMonday + earlierWeeks * 7) * DAY_MS).toISOString()
}

/** Sums the weeks: a session ends in one week, but can be in several model groups. */
export function totalUsage({ week }: QuiboUsageReady): Omit<QuiboUsageGroup, 'key'> {
  const tokens = week.flatMap((group) => group.tokens ?? [])
  const costs = week.flatMap((group) => group.cost ?? [])
  const sum = (values: readonly number[]): number => values.reduce((total, n) => total + n, 0)
  return {
    sessions: sum(week.map((group) => group.sessions)),
    unknownSessions: sum(week.map((group) => group.unknownSessions)),
    tokens: tokens.length
      ? {
          input: sum(tokens.map((t) => t.input)),
          output: sum(tokens.map((t) => t.output)),
          cacheRead: sum(tokens.map((t) => t.cacheRead)),
          cacheWrite: sum(tokens.map((t) => t.cacheWrite))
        }
      : null,
    cost: costs.length ? sum(costs) : null
  }
}

/** Newest week first; anything else by cost, with unknown costs last. */
export function sortUsage(
  report: QuiboUsageReady,
  grouping: QuiboUsageGrouping
): QuiboUsageGroup[] {
  return [...report[grouping]].sort((a, b) =>
    grouping === 'week'
      ? (b.key ?? '').localeCompare(a.key ?? '')
      : (b.cost ?? -1) - (a.cost ?? -1) || b.sessions - a.sessions
  )
}
