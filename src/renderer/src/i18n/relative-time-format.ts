import { relativeWordFitsCalendar } from '#shared/time-format/relative-word-calendar-fit'
import { getIntlLocale } from './i18n'

// Relative-time words follow the UI language; resolve plugin tags through getIntlLocale and cache per locale for live switches.
const cached = new Map<'auto' | 'always', { locale: string; formatter: Intl.RelativeTimeFormat }>()

export function getUiRelativeTimeFormatter(
  intlLocale: string = getIntlLocale(),
  numeric: 'auto' | 'always' = 'auto'
): Intl.RelativeTimeFormat {
  const locale = intlLocale
  let entry = cached.get(numeric)
  if (entry?.locale !== locale) {
    entry = { locale, formatter: new Intl.RelativeTimeFormat(locale, { numeric }) }
    cached.set(numeric, entry)
  }
  return entry.formatter
}

// Rolls days up into months and years so an old date reads "3 months ago", not "95 days ago".
// `now` is the time `diffMs` was measured from; pass it when that isn't the current time.
export function formatUiRelativeTime(
  diffMs: number,
  intlLocale?: string,
  now: number = Date.now()
): string {
  const formatter = getUiRelativeTimeFormatter(intlLocale)
  // "yesterday" and "last month" only when the calendar agrees, else "1 day ago" and "1 month ago".
  const formatDate = (value: number, unit: 'day' | 'month' | 'year'): string =>
    relativeWordFitsCalendar(now + diffMs, now, value, unit)
      ? formatter.format(value, unit)
      : getUiRelativeTimeFormatter(intlLocale, 'always').format(value, unit)
  const diffMinutes = Math.round(diffMs / 60_000)
  if (Math.abs(diffMinutes) < 60) {
    return formatter.format(diffMinutes, 'minute')
  }
  const diffHours = Math.round(diffMinutes / 60)
  if (Math.abs(diffHours) < 24) {
    return formatter.format(diffHours, 'hour')
  }
  const diffDays = Math.round(diffHours / 24)
  if (Math.abs(diffDays) < 30) {
    return formatDate(diffDays, 'day')
  }
  const diffMonths = Math.round(diffDays / 30)
  if (Math.abs(diffMonths) < 12) {
    return formatDate(diffMonths, 'month')
  }
  return formatDate(Math.round(diffDays / 365), 'year')
}

export function formatUiRelativeTimeFromDate(
  input: string,
  fallback = 'recently',
  intlLocale?: string
): string {
  const date = new Date(input)
  if (Number.isNaN(date.getTime())) {
    return fallback
  }
  return formatUiRelativeTime(date.getTime() - Date.now(), intlLocale)
}

type NarrowTimeUnit = 'second' | 'minute' | 'hour' | 'day'

let narrowRelativeCache: { locale: string; formatter: Intl.RelativeTimeFormat } | null = null
const narrowDurationCache = new Map<string, Intl.NumberFormat>()

// Compact relative time ("in 5m", "8h ago") in the UI language.
export function formatUiNarrowRelativeTime(
  value: number,
  unit: NarrowTimeUnit,
  intlLocale: string = getIntlLocale()
): string {
  const locale = intlLocale
  if (!narrowRelativeCache || narrowRelativeCache.locale !== locale) {
    narrowRelativeCache = {
      locale,
      formatter: new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'narrow' })
    }
  }
  return narrowRelativeCache.formatter.format(value, unit)
}

// Compact duration ("5m", "3h") in the UI language.
export function formatUiNarrowDuration(
  value: number,
  unit: NarrowTimeUnit,
  intlLocale: string = getIntlLocale()
): string {
  const locale = intlLocale
  const key = `${locale}\0${unit}`
  let formatter = narrowDurationCache.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' })
    narrowDurationCache.set(key, formatter)
  }
  return formatter.format(value)
}

// Compact duration rolled up to the largest whole unit ("30s", "2m", "1h", "1d").
export function formatUiNarrowDurationFromSeconds(seconds: number, intlLocale?: string): string {
  if (seconds < 60) {
    return formatUiNarrowDuration(seconds, 'second', intlLocale)
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return formatUiNarrowDuration(minutes, 'minute', intlLocale)
  }
  const hours = Math.round(seconds / 3600)
  if (hours < 24) {
    return formatUiNarrowDuration(hours, 'hour', intlLocale)
  }
  return formatUiNarrowDuration(Math.round(seconds / 86400), 'day', intlLocale)
}
