import {
  getNativeChatMessageDay,
  getNativeChatMessageTimeFormatter
} from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-time'
import { useSharedNowSnapshot } from '../../../../hooks/use-now'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'

export type MobileMessageTime = {
  label: (at: number) => string
  /** The label with today named too ("Today 2:56 PM"), for a line that stands alone. */
  dayLabel: (at: number) => string
  /** A status row's: the time today, else only the day. */
  compact: (at: number, since?: boolean) => string
  full: (at: number) => string
  /** The time alone, for a line under a label that names its day. */
  clock: (at: number) => string
  /** That label: "Today", "Yesterday", "Nov 14", then with the year. */
  day: (at: number) => string
  /** What several arrived between: "Today 10:30 – 11:08 AM". */
  range: (from: number, to: number) => string
}

/** Chat's time words: "2:56 PM" today, "Yesterday 2:56 PM", "Nov 14, 2:56 PM", then with the year.
 *  Re-renders only when the day changes. */
export function useMobileMessageTime(enabled = true): MobileMessageTime {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const today = useSharedNowSnapshot(30_000, getNativeChatMessageDay, enabled)
  const formatter = getNativeChatMessageTimeFormatter(locale, today)
  // An Invalid Date reads as no time: Intl throws on it.
  const valid = (at: number): Date | null => {
    const date = new Date(at)
    return Number.isNaN(date.getTime()) ? null : date
  }
  const label = (at: number) => {
    const date = valid(at)
    return date
      ? formatter.format(date, today.date, (time) =>
          t('chat.messageTime.yesterday', 'Yesterday {{time}}', { time })
        )
      : ''
  }
  return {
    label,
    dayLabel: (at) => {
      const date = valid(at)
      if (date === null || date.toDateString() !== today.date.toDateString()) {
        return label(at)
      }
      return t('chat.messageTime.today', 'Today {{time}}', { time: label(at) })
    },
    compact: (at, since) => {
      const date = valid(at)
      if (!date) {
        return ''
      }
      const yesterday = since
        ? t('bots.settingsPage.yesterday', 'yesterday')
        : t('settings.bots.memoryHistory.yesterday', 'Yesterday')
      return formatter.formatCompact(date, today.date, yesterday)
    },
    full: (at) => {
      const date = valid(at)
      return date ? formatter.formatFull(date) : ''
    },
    clock: (at) => {
      const date = valid(at)
      return date ? formatter.format(date, date) : ''
    },
    day: (at) => {
      const date = valid(at)
      if (!date) {
        return ''
      }
      return date.toDateString() === today.date.toDateString()
        ? t('components.native-chat.botRuns.today', 'Today')
        : formatter.formatCompact(
            date,
            today.date,
            t('settings.bots.memoryHistory.yesterday', 'Yesterday')
          )
    },
    range: (from, to) => {
      const first = valid(from)
      const last = valid(to)
      return first && last
        ? formatter.formatRange(
            first,
            last,
            today.date,
            (time) => t('chat.messageTime.today', 'Today {{time}}', { time }),
            (time) => t('chat.messageTime.yesterday', 'Yesterday {{time}}', { time })
          )
        : ''
    }
  }
}
