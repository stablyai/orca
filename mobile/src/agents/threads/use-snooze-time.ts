import { formatPhoneSnoozeTime } from '../../bots/items/bot-item-snooze-time'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useAgentSpinnerActive } from '../presentation/agent-spinner-visibility'

/** When a snooze ends, as "6:00 PM", "Thu 9:00 AM" or "Nov 30, 9:00 AM"; '' for none. */
export function useSnoozeTime(until: number | undefined): string {
  const locale = intlLocaleFor(useMobileUiLocale())
  const active = useAgentSpinnerActive()
  return useSharedNowSnapshot(
    30_000,
    (now) => (until === undefined ? '' : formatPhoneSnoozeTime(until, now, locale)),
    active && until !== undefined
  )
}
