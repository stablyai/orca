import {
  formatUiNarrowDuration,
  formatUiNarrowRelativeTime,
  getUiRelativeTimeFormatter
} from '@/i18n/relative-time-format'
import { useIntlLocale } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'

export function NativeChatRailPromptAge({ date }: { date: Date }): React.JSX.Element {
  const locale = useIntlLocale()
  const now = useNow(30_000)
  return <time dateTime={date.toISOString()}>{promptAge(date.getTime(), now, locale)}</time>
}

function promptAge(timestamp: number, now: number, locale: string): string {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  const parts = [
    [days, 'day'],
    [hours, 'hour'],
    [minutes % 60, 'minute']
  ] as const
  const [first, second] = parts.filter(([value]) => value > 0)
  if (!first) {
    return getUiRelativeTimeFormatter(locale).format(0, 'second')
  }
  // Other locales may place the relative word before the duration.
  if (second && /^en(-|$)/i.test(locale)) {
    return `${formatUiNarrowDuration(first[0], first[1], locale)} ${formatUiNarrowRelativeTime(-second[0], second[1], locale)}`
  }
  return formatUiNarrowRelativeTime(-first[0], first[1], locale)
}
