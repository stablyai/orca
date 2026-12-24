import React, { createContext, useContext } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { isUsageDimmed } from './usage-health-tone'
import type { UsageSection } from './usage-headline-sections'
import { UsageBar } from './usage-meter'
import { formatBareUsagePercentage, formatUsageReading } from './usage-percentage-label'
import { formatPoolRosterLabel } from './usage-pool-label'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import { formatLocalizedResetDuration, formatResetsInCaption } from './usage-reset-caption'

/** The account list's one clock and Used/Left setting; null where usage keeps its own layout. */
export const UsageListContext = createContext<{
  now: number
  display: UsagePercentageDisplay
} | null>(null)

/** Every limit of one account as "5h ▬▬ 1h 12m", aligned with the other accounts in the list. */
export function UsageLimitLines({
  limits,
  sections,
  className
}: {
  limits: ProviderRateLimits
  sections: { label: string; window: RateLimitWindow | null }[]
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const list = useContext(UsageListContext)
  const shown = sections.filter((section): section is UsageSection => Boolean(section.window))
  if (!list || shown.length === 0) {
    return null
  }
  const { now, display } = list
  const blocked = getBlockedUsageWindows(limits)
  const poolLabels = createPoolGroupLabelIndex(limits.buckets ?? [])
  const week = t('auto.components.status.bar.StatusBar.5c938d39ac', 'wk')
  const shortLabel = ({ label, window }: UsageSection): string => {
    if (isGroupedUsagePool(window)) {
      return formatPoolRosterLabel(window, poolLabels, t)
    }
    if (window === limits.fableWeekly) {
      return `${label} ${week}`
    }
    return window === limits.weekly ? week : formatCursorUsageBucketLabel(label, t)
  }

  return (
    <div
      data-usage-limits
      className={cn(
        'col-[3/-1] grid grid-cols-subgrid text-xs text-muted-foreground @max-[320px]:col-[2/-1]',
        className
      )}
    >
      {shown.map((section) => {
        const { usedPercent } = section.window
        const blocker = blocked.get(section.window)
        const reason = formatBlockedUsageReason(limits, blocker, now, t)
        // A blocked limit frees up when its blocker resets, not at its own reset.
        const resetsAt = blocker?.resetsAt ?? section.window.resetsAt
        const reading = formatUsageReading(limits, section, display, t, reason)
        const caption = formatResetsInCaption(resetsAt, now, intlLocale, t)
        const dimmed = isUsageDimmed(usedPercent, blocker !== undefined, true)
        return (
          <UsageReadingTooltip key={section.label} read={() => reading}>
            <div
              role="img"
              aria-label={[reading, caption].filter(Boolean).join(', ')}
              className={cn(
                'col-span-full grid h-5 grid-cols-subgrid items-center whitespace-nowrap',
                dimmed && 'opacity-50'
              )}
            >
              <span data-usage-label className="text-right @max-[320px]:text-left">
                {shortLabel(section)}
              </span>
              {Number.isFinite(usedPercent) ? (
                <UsageBar
                  usedPercent={usedPercent}
                  display={display}
                  tone={dimmed ? 'plain' : 'health'}
                  trackClassName="bg-foreground/10"
                  className={cn(
                    'h-1',
                    getDisplayedUsagePercentage(usedPercent, display) > 0 && '[&>span]:min-w-1'
                  )}
                />
              ) : (
                <span>{formatBareUsagePercentage(usedPercent, display, t)}</span>
              )}
              <span className="text-right tabular-nums">
                {formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
                  (caption && t('auto.components.status.bar.InlineUsageBars.now', 'now'))}
              </span>
            </div>
          </UsageReadingTooltip>
        )
      })}
    </div>
  )
}
