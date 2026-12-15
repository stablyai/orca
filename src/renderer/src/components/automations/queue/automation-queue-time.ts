import { formatUiNarrowDuration } from '@/i18n/relative-time-format'

const clockFormatters = new Map<string, Intl.DateTimeFormat>()

/** «12:05» in the UI locale. */
export function formatQueueClock(timestamp: number, intlLocale: string): string {
  let formatter = clockFormatters.get(intlLocale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlLocale, { hour: '2-digit', minute: '2-digit' })
    clockFormatters.set(intlLocale, formatter)
  }
  return formatter.format(timestamp)
}

/** «47m», «3h», «2d»: how long a flow has run, in its largest whole unit. */
export function formatQueueElapsed(ms: number, intlLocale: string): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) {
    return formatUiNarrowDuration(minutes, 'minute', intlLocale)
  }
  const hours = Math.floor(minutes / 60)
  return hours < 48
    ? formatUiNarrowDuration(hours, 'hour', intlLocale)
    : formatUiNarrowDuration(Math.floor(hours / 24), 'day', intlLocale)
}
