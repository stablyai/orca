import type { Translate } from '@/i18n/use-translate'
import type { UsageSection } from './usage-headline-sections'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { formatResetDuration } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'

const RESET_UNIT_FORMATS: Record<'minute' | 'hour' | 'day', Intl.NumberFormatOptions> = {
  minute: { style: 'unit', unit: 'minute', unitDisplay: 'short' },
  hour: { style: 'unit', unit: 'hour', unitDisplay: 'short' },
  day: { style: 'unit', unit: 'day', unitDisplay: 'short' }
}

export function validResetAt(resetsAt: number | null | undefined): number | null {
  return resetsAt != null && Number.isFinite(new Date(resetsAt).getTime()) ? resetsAt : null
}

/** Locale-aware "3h 35m" for a positive span. */
export function formatLocalizedDuration(ms: number, intlLocale: string): string {
  return formatResetDuration(ms, (value, unit) =>
    intlLocale.startsWith('en')
      ? formatUiNarrowDuration(value, unit, intlLocale)
      : uiNumberFormat(RESET_UNIT_FORMATS[unit], intlLocale).format(value)
  )
}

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
  return formatLocalizedDuration(at - now, intlLocale)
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

/** "Resets in 3h 12m" for the provider's next reset; Detailed rows show it beside the name. */
export function soonestResetLabel(
  sections: UsageSection[],
  now: number,
  intlLocale: string,
  t: Translate
): string | null {
  const resets = sections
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
