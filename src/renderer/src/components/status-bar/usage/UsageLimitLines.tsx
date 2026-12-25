import React, { createContext, useContext, useMemo } from 'react'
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
import { isUsageDimmed, STRONG_USAGE_TRACK_CLASS } from './usage-health-tone'
import { isScopedUsageWindow, type UsageSection } from './usage-headline-sections'
import { UsageBar } from './usage-meter'
import { formatBareUsagePercentage, formatUsageReading } from './usage-percentage-label'
import { formatPoolRosterLabel } from './usage-pool-label'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import { formatLocalizedResetDuration, formatResetsInCaption } from './usage-reset-caption'

/** The account list's Used/Left setting; null where usage keeps its own layout. */
export const UsageListContext = createContext<UsagePercentageDisplay | null>(null)

/** When the account list last saw a limit reset; readings are drawn as of then. */
export const UsageListExpiryContext = createContext(0)

/** The account list's countdown clock, apart from the others so a tick reaches only the limits. */
export const UsageListTimeContext = createContext(0)

/** The label drawn widest; the longest where text cannot be measured. */
function widestLabel(labels: readonly string[]): string {
  const canvas = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1)
  const context = canvas?.getContext('2d')
  if (context) {
    context.font = `12px ${getComputedStyle(document.body).fontFamily}`
  }
  const widths = labels.map((label) => context?.measureText(label).width ?? label.length)
  return labels[widths.indexOf(Math.max(...widths))]
}

/** Measured again only when a label changes, not on a clock tick. */
function useWidestLabel(lines: string): string {
  return useMemo(() => widestLabel(lines.split('\n')), [lines])
}

/** Limits as "5h ▬▬ 1h 12m", aligned with the other rows of the list. */
export function UsageLimitLines({
  limits,
  sections,
  summary = false,
  className
}: {
  limits: ProviderRateLimits
  sections: { label: string; window: RateLimitWindow | null }[]
  /** The agent list: grey bars, and no name on a main pool's limits. */
  summary?: boolean
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const display = useContext(UsageListContext)
  const now = useContext(UsageListTimeContext)
  const shown = sections.filter((section): section is UsageSection => Boolean(section.window))
  const poolLabels = createPoolGroupLabelIndex(limits.buckets ?? [])
  const week = t('auto.components.status.bar.StatusBar.5c938d39ac', 'wk')
  const shortLabel = ({ label, window }: UsageSection): string => {
    if (isGroupedUsagePool(window)) {
      const ownWindow = summary && !isScopedUsageWindow(limits, window)
      return (
        (ownWindow && formatPoolRosterLabel({ ...window, group: '' }, poolLabels, t)) ||
        formatPoolRosterLabel(window, poolLabels, t)
      )
    }
    if (window === limits.fableWeekly) {
      return `${label} ${week}`
    }
    return window === limits.weekly ? week : formatCursorUsageBucketLabel(label, t)
  }
  const labels = shown.map(shortLabel)
  const widest = useWidestLabel(labels.join('\n'))
  if (!display || shown.length === 0) {
    return null
  }
  const blocked = getBlockedUsageWindows(limits)

  return (
    <div
      data-usage-limits
      className={cn(
        'grid grid-cols-subgrid text-xs text-muted-foreground',
        summary ? 'col-span-full' : 'col-[3/-1] @max-[320px]:col-[2/-1]',
        className
      )}
    >
      {shown.map((section, index) => {
        const { usedPercent } = section.window
        const blocker = blocked.get(section.window)
        const reason = formatBlockedUsageReason(limits, blocker, now, t, poolLabels)
        // A blocked limit frees up when its blocker resets, not at its own reset.
        const resetsAt = blocker?.resetsAt ?? section.window.resetsAt
        const caption = formatResetsInCaption(resetsAt, now, intlLocale, t)
        return (
          <UsageLimitLine
            key={section.label}
            label={labels[index]}
            widest={widest}
            reading={formatUsageReading(limits, section, display, t, reason)}
            caption={caption}
            resetsIn={formatLocalizedResetDuration(resetsAt, now, intlLocale)}
            usedPercent={usedPercent}
            display={display}
            dimmed={isUsageDimmed(usedPercent, blocker !== undefined, !summary)}
            plain={summary}
          />
        )
      })}
    </div>
  )
}

// Why memo with text props: a clock tick redraws only the lines that now read differently.
const UsageLimitLine = React.memo(function UsageLimitLine({
  label,
  widest,
  reading,
  caption,
  resetsIn,
  usedPercent,
  display,
  dimmed,
  plain
}: {
  label: string
  /** The account's widest label, worked out once for all its lines. */
  widest: string
  reading: string
  caption: string | null
  resetsIn: string | null
  usedPercent: number
  display: UsagePercentageDisplay
  dimmed: boolean
  plain: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const spoken = [reading, caption].filter(Boolean).join(', ')
  return (
    // Without a countdown beside the bar, the hover says when the limit reset.
    <UsageReadingTooltip read={() => (resetsIn ? reading : spoken)}>
      <div
        role="img"
        aria-label={spoken}
        className={cn(
          'col-span-full grid min-h-5 grid-cols-subgrid items-center py-0.5',
          dimmed && 'opacity-50'
        )}
      >
        {/* Every label is as wide as the account's widest, so its bars wrap below their labels together. */}
        <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 @max-[240px]:contents">
          <span
            data-usage-label
            data-widest={widest}
            className="min-w-0 text-right wrap-anywhere after:invisible after:block after:h-0 after:overflow-hidden after:whitespace-pre after:content-[attr(data-widest)] @max-[240px]:text-left"
          >
            {label}
          </span>
          {Number.isFinite(usedPercent) ? (
            <UsageBar
              usedPercent={usedPercent}
              display={display}
              tone={plain || dimmed ? 'plain' : 'health'}
              // The first popover's grey bars match the status bar's.
              trackClassName={plain ? 'bg-foreground/20' : STRONG_USAGE_TRACK_CLASS}
              className={cn(
                plain && '*:bg-muted-foreground',
                'h-1 w-[72px] shrink-0 @max-[240px]:col-span-full @max-[240px]:row-start-2 @max-[240px]:w-full!',
                getDisplayedUsagePercentage(usedPercent, display) > 0 && '[&>span]:min-w-1'
              )}
            />
          ) : (
            <span>{formatBareUsagePercentage(usedPercent, display, t)}</span>
          )}
        </span>
        <span className="text-right whitespace-nowrap tabular-nums">{resetsIn}</span>
      </div>
    </UsageReadingTooltip>
  )
})
