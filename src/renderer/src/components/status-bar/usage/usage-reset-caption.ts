import type { Translate } from '@/i18n/use-translate'
import type { UsageSection } from './usage-headline-sections'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageResetDisplay } from '#shared/agent-usage/display/usage-reset-display'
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

export type FormatPendingReset = (resetsAt: number, now: number) => string | null

/** A pending reset for a narrow spot: "3h 35m", or "Wed 9:00 AM" by date; null when unknown or passed. */
export function formatShortReset(
  resetsAt: number | null | undefined,
  now: number,
  intlLocale: string,
  display: UsageResetDisplay
): string | null {
  const at = validResetAt(resetsAt)
  return display === 'dateTime' && at !== null && at > now
    ? formatUsageLimitResetClock(at, now, intlLocale, { short: true })
    : formatLocalizedResetDuration(at, now, intlLocale)
}

/** "resets in 3h 35m", by date "resets Wed, Dec 30, 9:00 AM", or "reset at 2:32 PM" once passed; null
 *  when the window reports no reset. */
export function formatResetsInCaption(
  resetsAt: number | null | undefined,
  now: number,
  intlLocale: string,
  t: Translate,
  display: UsageResetDisplay
): string | null {
  const at = validResetAt(resetsAt)
  if (at == null) {
    return null
  }
  if (display === 'dateTime' && at > now) {
    return t('auto.components.status.bar.InlineUsageBars.resetsAtTime', 'resets {{time}}', {
      time: formatUsageLimitResetClock(at, now, intlLocale)
    })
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

/** "Resets in 3h 12m" for the provider's next reset, else its latest passed one; Detailed rows show it beside the name.
 *  A window blocked by a spent one frees nothing at its own reset, so it is skipped. */
export function soonestResetLabel(
  sections: UsageSection[],
  now: number,
  intlLocale: string,
  t: Translate,
  display: UsageResetDisplay,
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
  const nextReset = pending.length > 0 ? Math.min(...pending) : Math.max(...resets)
  if (display === 'dateTime' && nextReset > now) {
    return t('auto.components.status.bar.UsageRosterPanel.resetsAtTime', 'Resets {{time}}', {
      time: formatUsageLimitResetClock(nextReset, now, intlLocale)
    })
  }
  const duration = formatLocalizedResetDuration(nextReset, now, intlLocale)
  return duration === null
    ? t('auto.components.status.bar.UsageRosterPanel.resetAt', 'Reset at {{time}}', {
        time: formatUsageLimitResetClock(nextReset, now, intlLocale, { short: true })
      })
    : t('auto.components.status.bar.UsageRosterPanel.resetsIn', 'Resets in {{duration}}', {
        duration
      })
}
