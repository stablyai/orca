import type { Translate } from '@/i18n/use-translate'
import type { UsagePaceColorBand } from '../../../../shared/agent-usage/display/usage-pace'
import type { UsagePercentageDisplay } from '../../../../shared/agent-usage/display/usage-percentage-display'
import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  formatCompactResetDuration,
  formatWindowLabel
} from '../status-bar/usage/rate-limit-window-localized-label'

/** Text color class per pace band; SVG strokes take it through currentColor. */
export const USAGE_PACE_BAND_TEXT_CLASS: Record<UsagePaceColorBand, string> = {
  green: 'text-status-success',
  yellow: 'text-status-warning',
  red: 'text-destructive'
}

export const USAGE_PACE_BAND_BG_CLASS: Record<UsagePaceColorBand, string> = {
  green: 'bg-status-success',
  yellow: 'bg-status-warning',
  red: 'bg-destructive'
}

/** Time left until the window resets ("3d 2h"; compact keeps "3d"), or null when no reset time is known. */
export function usageResetLabel(
  window: Pick<RateLimitWindow, 'windowMinutes' | 'resetsAt'>,
  now: number,
  t: Translate,
  compact = false
): string | null {
  if (window.resetsAt == null || !Number.isFinite(window.resetsAt)) {
    return null
  }
  const ms = window.resetsAt - now
  if (ms <= 0) {
    return t('usageIndicators.reset.now', 'now')
  }
  if (ms < 60_000) {
    return t('usageIndicators.reset.underMinute', '<1m')
  }
  const full = formatCompactResetDuration(ms, t)
  return compact ? full.split(' ')[0] : full
}

export function usageWindowLengthLabel(
  window: Pick<RateLimitWindow, 'windowMinutes'>,
  t: Translate
): string {
  if (window.windowMinutes % (60 * 24 * 7) === 0) {
    return formatWindowLabel(window.windowMinutes)
  }
  return formatCompactResetDuration(window.windowMinutes * 60_000, t)
}

export function usageIndicatorAccessibleLabel(args: {
  provider: string
  windowLabel: string
  percent: number
  resets: string | null
  display: UsagePercentageDisplay
  t: Translate
}): string {
  const { provider, windowLabel, percent, resets, display, t } = args
  if (resets !== null) {
    const vars = { provider, window: windowLabel, percent, resets }
    return display === 'remaining'
      ? t(
          'usageIndicators.ring.labelRemaining',
          '{{provider}} {{window}} usage: {{percent}}% left, resets in {{resets}}. Show usage',
          vars
        )
      : t(
          'usageIndicators.ring.label',
          '{{provider}} {{window}} usage: {{percent}}% used, resets in {{resets}}. Show usage',
          vars
        )
  }
  const vars = { provider, window: windowLabel, percent }
  return display === 'remaining'
    ? t(
        'usageIndicators.ring.labelRemainingNoReset',
        '{{provider}} {{window}} usage: {{percent}}% left. Show usage',
        vars
      )
    : t(
        'usageIndicators.ring.labelNoReset',
        '{{provider}} {{window}} usage: {{percent}}% used. Show usage',
        vars
      )
}
