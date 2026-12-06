import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
// Include the zone to distinguish repeated times when clocks fall back.
const GIT_HISTORY_TIMESTAMP_OPTIONS: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'long'
}
const GIT_HISTORY_TIMESTAMP_COMPACT_OPTIONS: Intl.DateTimeFormatOptions = {
  dateStyle: 'short',
  timeStyle: 'short'
}
const GIT_HISTORY_DATE_ONLY_OPTIONS: Intl.DateTimeFormatOptions = {
  dateStyle: 'short'
}

export const GIT_HISTORY_FULL_TIMESTAMP_MIN_WIDTH = 200
const GIT_HISTORY_COMPACT_TIMESTAMP_MIN_WIDTH = 132

function formatGitHistoryDate(
  timestamp: number | undefined,
  options: Intl.DateTimeFormatOptions,
  intlLocale?: string
): string {
  if (timestamp == null || !Number.isFinite(timestamp)) {
    return ''
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return uiDateTimeFormat(options, intlLocale).format(date)
}

export function formatGitHistoryTimestamp(
  timestamp: number | undefined,
  intlLocale?: string
): string {
  return formatGitHistoryDate(timestamp, GIT_HISTORY_TIMESTAMP_OPTIONS, intlLocale)
}

export function formatGitHistoryTimestampForWidth(
  timestamp: number | undefined,
  columnWidth: number,
  intlLocale?: string
): string {
  const options =
    columnWidth >= GIT_HISTORY_FULL_TIMESTAMP_MIN_WIDTH
      ? GIT_HISTORY_TIMESTAMP_OPTIONS
      : columnWidth >= GIT_HISTORY_COMPACT_TIMESTAMP_MIN_WIDTH
        ? GIT_HISTORY_TIMESTAMP_COMPACT_OPTIONS
        : GIT_HISTORY_DATE_ONLY_OPTIONS
  return formatGitHistoryDate(timestamp, options, intlLocale)
}

/** Relative commit age ("2 hours ago") for compact commit rows. */
export function formatGitHistoryAge(timestamp: number | undefined, intlLocale?: string): string {
  if (timestamp == null || !Number.isFinite(timestamp)) {
    return ''
  }
  return formatUiRelativeTime(timestamp - Date.now(), intlLocale)
}
