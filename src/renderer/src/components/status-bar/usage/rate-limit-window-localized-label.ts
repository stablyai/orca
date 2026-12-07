import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatResetDuration } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel as formatSharedWindowLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'

const WEEK_MINUTES = 60 * 24 * 7

// Why: shared formatting stays English for mobile; only the week unit has desktop copy.
export function formatWindowLabel(windowMinutes: number): string {
  if (windowMinutes === WEEK_MINUTES) {
    return translate('auto.components.status.bar.StatusBar.5c938d39ac', 'wk')
  }
  if (windowMinutes > WEEK_MINUTES && windowMinutes % WEEK_MINUTES === 0) {
    return translate('auto.components.status.bar.StatusBar.windowWeeks', '{{value0}}wk', {
      value0: windowMinutes / WEEK_MINUTES
    })
  }
  return formatSharedWindowLabel(windowMinutes)
}

// Why: Intl short/narrow units are wide or English in several locales; catalog keys keep "2j 9h" compact.
const RESET_UNIT_LABELS = {
  minute: (value: number, t: Translate) =>
    t('auto.components.status.bar.StatusBar.resetMinutes', '{{value}}m', { value }),
  hour: (value: number, t: Translate) =>
    t('auto.components.status.bar.StatusBar.resetHours', '{{value}}h', { value }),
  day: (value: number, t: Translate) =>
    t('auto.components.status.bar.StatusBar.resetDays', '{{value}}d', { value })
}

/** Compact time-until-reset in the UI language ("2d 9h", "2j 9h"); nonpositive values read "now".
 *  Components pass useTranslate()'s `t` so a language switch re-renders the label. */
export function formatLocalizedCompactResetDuration(ms: number, t: Translate = translate): string {
  return ms <= 0
    ? t('auto.components.status.bar.InlineUsageBars.now', 'now')
    : formatResetDuration(ms, (value, unit) => RESET_UNIT_LABELS[unit](value, t))
}

export function formatRateLimitWindowChipLabel(
  window: { windowMinutes: number; resetsAt: number | null },
  now: number = Date.now()
): string {
  if (window.resetsAt != null) {
    return formatLocalizedCompactResetDuration(window.resetsAt - now)
  }
  return formatWindowLabel(window.windowMinutes)
}
