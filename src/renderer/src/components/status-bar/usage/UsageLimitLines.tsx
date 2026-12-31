import React, { useContext, useMemo } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '#shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool
} from '#shared/agent-usage/display/grouped-usage-pool'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { isUsageDimmed, STRONG_USAGE_TRACK_CLASS } from './usage-health-tone'
import { FullSpentBarContext, UsageBar, UsageValue } from './usage-meter'
import { formatUsagePercentageLabel, formatUsageReading } from './usage-percentage-label'
import { formatPoolRosterLabel } from './usage-pool-label'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import { formatLocalizedResetDuration, formatResetsInCaption } from './usage-reset-caption'

export function UsageLimitLines({
  limits,
  sections,
  blocked,
  display,
  now,
  account
}: {
  limits: ProviderRateLimits
  sections: { label: string; window: RateLimitWindow | null }[]
  blocked: ReadonlyMap<RateLimitWindow, RateLimitWindow>
  display: UsagePercentageDisplay
  now: number
  /** In an account list, only the hovered bar needs a tooltip. */
  account?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const fullWhenSpent = useContext(FullSpentBarContext)
  const { buckets } = limits
  const poolLabels = useMemo(() => createPoolGroupLabelIndex(buckets ?? []), [buckets])
  if (!sections.some(({ window }) => window)) {
    return null
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(48px,2fr)_max-content_max-content] gap-x-2 text-xs text-muted-foreground @max-[240px]:grid-cols-[minmax(0,1fr)_max-content_max-content] @max-[240px]:gap-x-1.5 @max-[180px]:grid-cols-[minmax(0,1fr)_max-content]">
      {sections.map(({ label, window }) => {
        if (!window) {
          return null
        }
        const { usedPercent } = window
        const blocker = blocked.get(window)
        const dimmed = isUsageDimmed(usedPercent, blocker !== undefined, fullWhenSpent)
        const resetsAt = blocker ? blocker.resetsAt : window.resetsAt
        const duration = formatLocalizedResetDuration(resetsAt, now, intlLocale)
        const reason = formatBlockedUsageReason(limits, blocker, now, t, poolLabels)
        const shortLabel = isGroupedUsagePool(window)
          ? formatPoolRosterLabel(window, poolLabels, t)
          : formatCursorUsageBucketLabel(label, t)
        return (
          <UsageReadingTooltip
            key={label}
            account={account}
            read={() => {
              const reading = formatUsageReading(limits, { label, window }, display, t, reason)
              const caption =
                !duration && !reason && formatResetsInCaption(resetsAt, now, intlLocale, t)
              return caption ? `${reading}, ${caption}` : reading
            }}
          >
            <div className="col-span-full grid min-h-5 grid-cols-subgrid items-center py-0.5">
              <span className="min-w-0 wrap-anywhere @max-[180px]:col-span-full">{shortLabel}</span>
              <UsageBar
                usedPercent={usedPercent}
                display={display}
                tone={dimmed ? 'plain' : 'health'}
                trackClassName={STRONG_USAGE_TRACK_CLASS}
                className={cn(
                  'h-1 w-full @max-[240px]:col-span-full @max-[240px]:row-start-2 @max-[180px]:row-start-3',
                  dimmed && 'opacity-50',
                  getDisplayedUsagePercentage(usedPercent, display) > 0 && '[&>span]:min-w-1'
                )}
              />
              <span className="text-right whitespace-nowrap tabular-nums @max-[180px]:text-left">
                <span aria-hidden={Boolean(reason)}>{duration}</span>
                {reason ? <span className="sr-only">{reason}</span> : null}
              </span>
              <span className="text-right font-medium text-foreground">
                <span aria-hidden="true">
                  <UsageValue usedPercent={usedPercent} display={display} />
                </span>
                <span className="sr-only">
                  {formatUsagePercentageLabel(usedPercent, display, t)}
                </span>
              </span>
            </div>
          </UsageReadingTooltip>
        )
      })}
    </div>
  )
}
