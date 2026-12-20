import { formatUiNarrowDuration } from '@/i18n/relative-time-format'

/** Compact agent-work time ("3d 14h", "2h 5m", "6m") in the UI locale's narrow units. */
export function formatStatsWorkedDuration(ms: number, intlLocale: string): string {
  if (ms <= 0) {
    return formatUiNarrowDuration(0, 'minute', intlLocale)
  }

  const totalMinutes = Math.floor(ms / 60_000)
  const totalHours = Math.floor(totalMinutes / 60)
  const totalDays = Math.floor(totalHours / 24)
  const remainingHours = totalHours % 24
  const remainingMinutes = totalMinutes % 60
  const part = (value: number, unit: 'day' | 'hour' | 'minute') =>
    formatUiNarrowDuration(value, unit, intlLocale)

  if (totalDays > 0) {
    return `${part(totalDays, 'day')} ${part(remainingHours, 'hour')}`
  }
  if (totalHours > 0) {
    return `${part(totalHours, 'hour')} ${part(remainingMinutes, 'minute')}`
  }
  return part(totalMinutes, 'minute')
}
