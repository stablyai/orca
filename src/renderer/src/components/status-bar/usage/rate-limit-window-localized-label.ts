import { getIntlLocale, i18n, translate } from '@/i18n/i18n'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import type { Translate } from '@/i18n/use-translate'
import {
  formatResetDuration,
  validResetAt
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel as formatSharedWindowLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'

const WEEK_MINUTES = 60 * 24 * 7

const RESET_UNIT_FORMATS: Record<'minute' | 'hour' | 'day', Intl.NumberFormatOptions> = {
  minute: { style: 'unit', unit: 'minute', unitDisplay: 'short' },
  hour: { style: 'unit', unit: 'hour', unitDisplay: 'short' },
  day: { style: 'unit', unit: 'day', unitDisplay: 'short' }
}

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
  const intlLocale = getIntlLocale()
  const isEnglish = intlLocale.startsWith('en')
  return formatResetDuration(ms, (value, unit) => {
    let key: string
    let fallback: string
    let suffix: string
    switch (unit) {
      case 'minute':
        key = 'auto.components.status.bar.StatusBar.resetMinuteSuffix'
        fallback = 'm'
        suffix = t('auto.components.status.bar.StatusBar.resetMinuteSuffix', 'm')
        break
      case 'hour':
        key = 'auto.components.status.bar.StatusBar.resetHourSuffix'
        fallback = 'h'
        suffix = t('auto.components.status.bar.StatusBar.resetHourSuffix', 'h')
        break
      case 'day':
        key = 'auto.components.status.bar.StatusBar.resetDaySuffix'
        fallback = 'd'
        suffix = t('auto.components.status.bar.StatusBar.resetDaySuffix', 'd')
        break
    }
    // Honor locales with explicit compact suffixes (e.g. French "min"/"h"/"j"); otherwise match the usage menu's Intl units (#49651).
    if (isEnglish || suffix !== fallback || i18n.exists(key, { fallbackLng: false })) {
      return `${value}${suffix}`
    }
    return uiNumberFormat(RESET_UNIT_FORMATS[unit], intlLocale).format(value)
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
