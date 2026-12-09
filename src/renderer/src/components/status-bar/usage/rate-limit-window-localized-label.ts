import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  formatResetDuration,
  validResetAt
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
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

export function formatCompactResetDuration(ms: number, t: Translate): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return formatResetDuration(ms)
  }
  // Why: keep unit suffixes compact; future fills (especially de/tr/ru) need language review under #49650.
  return formatResetDuration(ms, (value, unit) => {
    switch (unit) {
      case 'minute':
        return `${value}${t('auto.components.status.bar.StatusBar.resetMinuteSuffix', 'm')}`
      case 'hour':
        return `${value}${t('auto.components.status.bar.StatusBar.resetHourSuffix', 'h')}`
      case 'day':
        return `${value}${t('auto.components.status.bar.StatusBar.resetDaySuffix', 'd')}`
    }
  })
}

export function formatRateLimitWindowChipLabel(
  window: { windowMinutes: number; resetsAt: number | null },
  now: number = Date.now(),
  t: Translate = translate
): string {
  const resetsAt = validResetAt(window.resetsAt)
  if (resetsAt != null) {
    return formatCompactResetDuration(resetsAt - now, t)
  }
  return formatWindowLabel(window.windowMinutes)
}
