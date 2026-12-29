import { DEFAULT_UI_LOCALE } from '../../../shared/i18n/ui-locale'
import { formatShortTimeAgo } from '../../../shared/time-format/short-time-ago'
import { formatUiNarrowDuration, getUiRelativeTimeFormatter } from './relative-time-format'

export function formatUiShortTimeAgo(timestamp: number, locale: string, now = Date.now()): string {
  if (locale === DEFAULT_UI_LOCALE) {
    return formatShortTimeAgo(timestamp, now)
  }
  return formatShortTimeAgo(timestamp, now, (value, unit) =>
    unit === 'second'
      ? getUiRelativeTimeFormatter(locale).format(value, unit)
      : formatUiNarrowDuration(value, unit, locale)
  )
}
