import type { UsagePaceColorBand } from '../../../../shared/agent-usage/display/usage-pace'
import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatResetDuration } from '../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'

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

function formatWindowLength(minutes: number): string {
  if (minutes % 1440 === 0) {
    return `${minutes / 1440}d`
  }
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
}

/** Time left until the window resets ("3d 2h"; compact keeps "3d"); its length when no reset time is known. */
export function usageResetLabel(
  window: Pick<RateLimitWindow, 'windowMinutes' | 'resetsAt'>,
  now: number,
  compact = false
): string {
  if (window.resetsAt == null || !Number.isFinite(window.resetsAt)) {
    return formatWindowLength(window.windowMinutes)
  }
  const ms = window.resetsAt - now
  if (ms <= 0) {
    return 'now'
  }
  if (ms < 60_000) {
    return '<1m'
  }
  const full = formatResetDuration(ms)
  return compact ? full.split(' ')[0] : full
}

export function usageWindowLengthLabel(window: Pick<RateLimitWindow, 'windowMinutes'>): string {
  return formatWindowLength(window.windowMinutes)
}
