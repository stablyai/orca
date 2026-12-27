import { getIntlLocale } from './i18n'

type WeekdayStyle = 'long' | 'short'

// Weekday words follow the UI language; resolve plugin pack tags and cache per locale for live switches.
const cached: Partial<Record<WeekdayStyle, { locale: string; names: readonly string[] }>> = {}

// 2026-01-04 is Sunday: preserve cron/RRULE Sunday indexing regardless of the locale’s first weekday.
const SUNDAY_UTC_MS = Date.UTC(2026, 0, 4)
const DAY_MS = 24 * 60 * 60 * 1000

export function getUiWeekdayNames(
  intlLocale: string = getIntlLocale(),
  style: WeekdayStyle = 'long'
): readonly string[] {
  const locale = intlLocale
  let entry = cached[style]
  if (entry?.locale !== locale) {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' })
    entry = {
      locale,
      names: Array.from({ length: 7 }, (_, index) =>
        formatter.format(new Date(SUNDAY_UTC_MS + index * DAY_MS))
      )
    }
    cached[style] = entry
  }
  return entry.names
}
