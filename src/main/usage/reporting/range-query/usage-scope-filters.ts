import {
  getLocalUsageDay,
  getUsageRangeCutoff,
  type UsageCalendarRange
} from './usage-calendar-range'

export function filterUsageDaily<T extends { day: string; worktreeId: string | null }>(
  daily: readonly T[],
  scope: 'orca' | 'all',
  range: UsageCalendarRange
): T[] {
  const cutoff = getUsageRangeCutoff(range)
  return daily.filter((entry) => {
    if (cutoff && entry.day < cutoff) {
      return false
    }
    return scope === 'all' || entry.worktreeId !== null
  })
}

export function filterUsageSessions<
  T extends {
    lastTimestamp: string
    locationBreakdown: readonly { worktreeId: string | null }[]
  }
>(sessions: readonly T[], scope: 'orca' | 'all', range: UsageCalendarRange): T[] {
  const cutoff = getUsageRangeCutoff(range)
  return sessions.filter((session) => {
    const day = getLocalUsageDay(session.lastTimestamp)
    if (!day || (cutoff && day < cutoff)) {
      return false
    }
    return scope === 'all' || session.locationBreakdown.some((entry) => entry.worktreeId !== null)
  })
}

/** Rows on or after `day`; every scanner keeps daily rows sorted by day, oldest first. */
export function dailyRowsFrom<T extends { day: string }>(rows: readonly T[], day: string): T[] {
  let start = rows.length
  while (start > 0 && rows[start - 1].day >= day) {
    start--
  }
  return rows.slice(start)
}
