import {
  clampUsedPercent,
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'

/** Used % at which usage turns yellow (20% or less left). */
export const USAGE_WARNING_PERCENT = 80

export type UsageHealthTone = 'plain' | 'healthy' | 'warning' | 'spent'

const BAR_CLASS: Record<UsageHealthTone, string> = {
  plain: 'bg-muted-foreground/40',
  healthy: 'bg-emerald-600 dark:bg-emerald-500',
  // Why 600 in light: yellow-500 barely separates from the light track.
  warning: 'bg-yellow-600 dark:bg-yellow-500',
  spent: 'bg-red-500'
}

/**
 * 'health' colors by consumption (account popover, Settings, chat's usage card);
 * 'plain' keeps the grey meter (status bar and the first popover).
 */
export type UsageBarTone = 'health' | 'plain'

/** Rounded like the label, so a bar turns red exactly when its number reads 100%. */
export function isUsageSpent(usedPercent: number): boolean {
  return clampUsedPercent(usedPercent) >= 100
}

/** A blocked window is dimmed, unless it is itself spent: that is worth seeing at full strength. */
export function isUsageDimmed(usedPercent: number, blocked: boolean): boolean {
  return blocked && !isUsageSpent(usedPercent)
}

/** A bar's color and width in %; null when the provider sent no number. */
export function usageFill(
  usedPercent: number,
  display: UsagePercentageDisplay,
  tone: UsageBarTone = 'health',
  blocked = false
): { tone: UsageHealthTone; width: number; className: string } | null {
  if (!Number.isFinite(usedPercent)) {
    return null
  }
  const width = getDisplayedUsagePercentage(usedPercent, display)
  if (tone === 'plain' || isUsageDimmed(usedPercent, blocked)) {
    return { tone: 'plain', width, className: BAR_CLASS.plain }
  }
  if (isUsageSpent(usedPercent)) {
    // Why full in Left too: an empty bar would hide the one limit that matters.
    return { tone: 'spent', width: 100, className: BAR_CLASS.spent }
  }
  const health = clampUsedPercent(usedPercent) >= USAGE_WARNING_PERCENT ? 'warning' : 'healthy'
  return { tone: health, width, className: BAR_CLASS[health] }
}
