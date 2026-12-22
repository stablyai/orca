import type { Translate } from '@/i18n/use-translate'
import type { UsageSection } from './usage-headline-sections'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { formatUsageLimitResetClock } from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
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

/** "resets in 3h 35m" / "resets now"; null when the window reports no reset. */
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
    ? t('auto.components.status.bar.InlineUsageBars.resetsNow', 'resets now')
    : t('auto.components.status.bar.InlineUsageBars.resetsIn', 'resets in {{duration}}', {
        duration
      })
}

/** "Reset at 3:40 PM" for a reset that has passed, with the date when it was not today. */
export function formatResetAtCaption(
  window: RateLimitWindow,
  now: number,
  intlLocale: string,
  t: Translate
): string | null {
  const at = validResetAt(window.resetsAt)
  return at === null
    ? null
    : t('auto.components.status.bar.UsageRosterPanel.resetAt', 'Reset at {{time}}', {
        time: formatUsageLimitResetClock(at, now, intlLocale, { short: true })
      })
}

/** "Resets in 3h 12m" for the provider's next reset; Detailed rows show it beside the name.
 *  A window blocked by a spent one frees nothing at its own reset, so it is skipped. */
export function soonestResetLabel(
  sections: UsageSection[],
  now: number,
  intlLocale: string,
  t: Translate,
  blocked?: ReadonlyMap<RateLimitWindow, RateLimitWindow> | null
): string | null {
  const resets = sections
    .filter((section) => !blocked?.has(section.window))
    .map((section) => validResetAt(section.window.resetsAt))
    .filter((resetAt): resetAt is number => resetAt !== null)
  if (resets.length === 0) {
    return null
  }
  // Why: a passed reset in a stale snapshot must not hide the next pending one.
  const pending = resets.filter((resetAt) => resetAt > now)
  const nextReset = Math.min(...(pending.length > 0 ? pending : resets))
  const duration = formatLocalizedResetDuration(nextReset, now, intlLocale)
  return duration === null
    ? t('auto.components.status.bar.UsageRosterPanel.resetsNow', 'Resets now')
    : t('auto.components.status.bar.UsageRosterPanel.resetsIn', 'Resets in {{duration}}', {
        duration
      })
}
