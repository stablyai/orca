export type UsageCalendarRange = '7d' | '30d' | '90d' | 'all'

export function formatLocalDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Moves a YYYY-MM-DD day by whole calendar days. */
export function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function getUsageRangeCutoff(range: UsageCalendarRange): string | null {
  if (range === 'all') {
    return null
  }
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90
  const cutoff = new Date()
  cutoff.setHours(0, 0, 0, 0)
  cutoff.setDate(cutoff.getDate() - (days - 1))
  return formatLocalDay(cutoff)
}

export function getLocalUsageDay(timestamp: string): string | null {
  const parsed = new Date(timestamp)
  return Number.isNaN(parsed.getTime()) ? null : formatLocalDay(parsed)
}

/** Identifies the calendar rules saved local days were made with. */
export function getUsageTimeZoneKey(): string {
  const year = new Date().getFullYear()
  // Intl cannot name every TZ setting that Date honors, so include the offsets.
  return [
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    process.env.TZ,
    new Date(year, 0, 1).getTimezoneOffset(),
    new Date(year, 6, 1).getTimezoneOffset()
  ].join('|')
}
