import {
  getUsageHealthTone,
  type UsageHealthTone
} from '#shared/agent-usage/display/usage-percentage-display'

export {
  getUsageHealthTone,
  USAGE_URGENT_PERCENT,
  USAGE_WARNING_PERCENT
} from '#shared/agent-usage/display/usage-percentage-display'
export type { UsageHealthTone }

const BAR_CLASS: Record<UsageHealthTone, string> = {
  healthy: 'bg-emerald-600 dark:bg-emerald-500',
  // Why 600 in light: yellow-500 barely separates from the light track.
  warning: 'bg-yellow-600 dark:bg-yellow-500',
  urgent: 'bg-red-500'
}

/** Grey fill for bars outside a provider's details card, where usage stays uncolored. */
export const PLAIN_USAGE_BAR_CLASS = 'bg-muted-foreground/40'

/** Empty track for surfaces whose own background matches or nears `bg-muted`. */
export const STRONG_USAGE_TRACK_CLASS = 'bg-foreground/10'

/**
 * 'health' colors the fill green/yellow/red by consumption (provider details card only);
 * 'plain' keeps it grey everywhere else.
 */
export type UsageBarTone = 'health' | 'plain'

export function usageBarClass(usedPercent: number, tone: UsageBarTone = 'health'): string {
  return tone === 'plain' ? PLAIN_USAGE_BAR_CLASS : BAR_CLASS[getUsageHealthTone(usedPercent)]
}
