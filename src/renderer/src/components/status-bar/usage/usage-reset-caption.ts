import type { Translate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { formatUsageLimitResetClock } from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import {
  formatResetDuration,
  validResetAt
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'

const RESET_UNIT_FORMATS: Record<'minute' | 'hour' | 'day', Intl.NumberFormatOptions> = {
  minute: { style: 'unit', unit: 'minute', unitDisplay: 'short' },
  hour: { style: 'unit', unit: 'hour', unitDisplay: 'short' },
  day: { style: 'unit', unit: 'day', unitDisplay: 'short' }
}

export { validResetAt }

/** Locale-aware "3h 35m"; null when the reset is unknown or already passed. */
export function formatLocalizedResetDuration(
  resetsAt: number | null | undefined,
  now: number,
  intlLocale: string
): string | null {
  const at = validResetAt(resetsAt)
  if (at == null || at <= now) {
    return null
  }
  return formatResetDuration(at - now, (value, unit) =>
    intlLocale.startsWith('en')
      ? formatUiNarrowDuration(value, unit, intlLocale)
      : uiNumberFormat(RESET_UNIT_FORMATS[unit], intlLocale).format(value)
  )
}

/** "resets in 3h 35m" / "reset at 2:32 PM"; null when the window reports no reset. */
export function formatResetsInCaption(
  resetsAt: number | null | undefined,
  now: number,
  intlLocale: string,
  t: Translate
): string | null {
  const at = validResetAt(resetsAt)
  if (at == null) {
    return null
  }
  const duration = formatLocalizedResetDuration(at, now, intlLocale)
  return duration === null
    ? t('auto.components.status.bar.InlineUsageBars.resetAt', 'reset at {{time}}', {
        time: formatUsageLimitResetClock(at, now, intlLocale, { short: true })
      })
    : t('auto.components.status.bar.InlineUsageBars.resetsIn', 'resets in {{duration}}', {
        duration
      })
}
