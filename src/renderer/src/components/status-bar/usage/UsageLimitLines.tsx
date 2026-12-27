import React, { createContext, Fragment, useContext, useMemo } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '#shared/agent-usage/rate-limits/cursor-usage-buckets'
import { isAntigravityPrimaryBucket } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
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
import { isScopedUsageWindow, type UsageSection } from './usage-headline-sections'
import { UsageBar } from './usage-meter'
import { formatBareUsagePercentage, formatUsageReading } from './usage-percentage-label'
import { formatPoolRosterLabel } from './usage-pool-label'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import {
  formatLocalizedResetDuration,
  formatResetsInCaption,
  validResetAt
} from './usage-reset-caption'

/** The account list's Used/Left setting; null where usage keeps its own layout. */
export const UsageListContext = createContext<UsagePercentageDisplay | null>(null)

/** Whether the account rows' columns include one for Fable; null where every limit has a line of its own. */
export const UsageListFableContext = createContext<boolean | null>(null)

/** When the account list last saw a limit reset; readings are drawn as of then. */
export const UsageListExpiryContext = createContext(0)

/** The account list's countdown clock, apart from the others so a tick reaches only the limits. */
export const UsageListTimeContext = createContext(0)

/** Whether a limit without a reset time is known to begin its countdown with the first use. */
function startsWithUse({ provider }: ProviderRateLimits, window: RateLimitWindow): boolean {
  // Why only these: other limits can reset on a schedule of their own, used or not.
  const countsFromUse =
    provider === 'antigravity'
      ? window.windowMinutes > 0
      : (provider === 'claude' || provider === 'codex') && window.windowMinutes === 300
  return countsFromUse && window.usedPercent === 0 && validResetAt(window.resetsAt) === null
}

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
  const fableColumn = useContext(UsageListFableContext)
  const inRow = fableColumn !== null
  // The account list compares Gemini's limits; other models show only where Gemini has none.
  const isListed = (window: RateLimitWindow): boolean =>
    summary || limits.provider !== 'antigravity' || !isScopedUsageWindow(limits, window)
  const shown = sections.filter((section): section is UsageSection =>
    Boolean(section.window && isListed(section.window))
  )
  const poolLabels = createPoolGroupLabelIndex(limits.buckets ?? [])
  const week = t('auto.components.status.bar.StatusBar.5c938d39ac', 'wk')
  const shortLabel = ({ label, window }: UsageSection): string => {
    if (isGroupedUsagePool(window)) {
      const isMain = summary
        ? !isScopedUsageWindow(limits, window)
        : isAntigravityPrimaryBucket(window)
      const windowLabel = isMain && formatPoolRosterLabel({ ...window, group: '' }, poolLabels, t)
      return windowLabel || formatPoolRosterLabel(window, poolLabels, t)
    }
    if (window === limits.fableWeekly) {
      return fableColumn ? week : `${label} ${week}`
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
        'grid grid-cols-subgrid text-muted-foreground',
        summary ? 'col-span-full text-xs' : 'col-[3/-1] text-2xs @max-[440px]:col-[2/-1]',
        inRow && '@max-[440px]:pt-0.5',
        className
      )}
    >
      {shown.map((section, index) => {
        const { usedPercent } = section.window
        const blocker = blocked.get(section.window)
        const reason = formatBlockedUsageReason(limits, blocker, now, t, poolLabels)
        // A blocked limit frees up when its blocker resets, not at its own reset.
        const resetsAt = blocker?.resetsAt ?? section.window.resetsAt
        const caption =
          !blocker && startsWithUse(limits, section.window)
            ? t('statusBar.usage.startsWithUse', 'starts when you use it')
            : formatResetsInCaption(resetsAt, now, intlLocale, t)
        const dimmed = isUsageDimmed(usedPercent, blocker !== undefined, !summary)
        const isFable = fableColumn === true && section.window === limits.fableWeekly
        const line = (
          <UsageLimitLine
            key={section.label}
            label={labels[index]}
            widest={widest}
            reading={formatUsageReading(limits, section, display, t, reason)}
            caption={caption}
            resetsIn={formatLocalizedResetDuration(resetsAt, now, intlLocale)}
            place={!inRow ? 'line' : isFable ? 'fable' : 'main'}
            usedPercent={usedPercent}
            display={display}
            dimmed={dimmed}
            summary={summary}
          />
        )
        return isFable && !limits.weekly ? (
          <Fragment key={section.label}>
            <span aria-hidden className="col-start-1 self-center justify-self-end">
              {week}
            </span>
            {line}
          </Fragment>
        ) : (
          line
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
  place,
  usedPercent,
  display,
  dimmed,
  summary
}: {
  label: string
  /** The account's widest label, worked out once for all its lines. */
  widest: string
  reading: string
  caption: string | null
  resetsIn: string | null
  /** A line of its own, or a cell of an account's row; Fable's shares the weekly line and its label. */
  place: 'line' | 'main' | 'fable'
  usedPercent: number
  display: UsagePercentageDisplay
  dimmed: boolean
  summary: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const spoken = [reading, caption].filter(Boolean).join(', ')
  const inRow = place !== 'line'
  const bar = Number.isFinite(usedPercent) ? (
    <UsageBar
      usedPercent={usedPercent}
      display={display}
      tone={summary || dimmed ? 'plain' : 'health'}
      // The first popover's grey bars match the status bar's.
      trackClassName={summary ? 'bg-foreground/20' : STRONG_USAGE_TRACK_CLASS}
      className={cn(
        'h-1 shrink-0',
        summary && 'w-[72px] *:bg-muted-foreground',
        !summary && 'w-12',
        inRow
          ? cn('@max-[440px]:w-full', dimmed && 'opacity-50')
          : '@max-[240px]:col-span-full @max-[240px]:row-start-2 @max-[240px]:w-full!',
        getDisplayedUsagePercentage(usedPercent, display) > 0 && '[&>span]:min-w-1'
      )}
    />
  ) : (
    <span>{formatBareUsagePercentage(usedPercent, display, t)}</span>
  )
  const name = (
    <span
      data-usage-label
      data-widest={widest}
      className={cn(
        'min-w-0 wrap-anywhere after:invisible after:block after:h-0 after:overflow-hidden after:whitespace-pre after:content-[attr(data-widest)]',
        'text-right',
        inRow ? 'justify-self-end' : '@max-[240px]:text-left'
      )}
    >
      {label}
    </span>
  )
  // A blocked limit waits for the spent one, whose line already says how long.
  const time = dimmed && !summary ? null : resetsIn
  return (
    // Without a countdown beside the bar, the hover says when the limit reset.
    <UsageReadingTooltip read={() => (resetsIn ? reading : spoken)}>
      <div
        role="img"
        aria-label={spoken}
        className={cn(
          'grid grid-cols-subgrid items-center',
          place === 'line' && 'col-span-full',
          place === 'main' && 'col-span-3',
          place === 'fable' && 'col-[-3/-1] pl-1.5 @max-[440px]:pl-0',
          summary ? 'min-h-5 py-0.5' : 'min-h-4',
          !summary && !inRow && '@max-[240px]:pb-[3px]',
          dimmed && !inRow && 'opacity-50'
        )}
      >
        {inRow ? (
          <>
            {place === 'main' ? name : null}
            {bar}
          </>
        ) : (
          // Every label is as wide as the account's widest, so its bars wrap below their labels together.
          <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 @max-[240px]:contents">
            {name}
            {bar}
          </span>
        )}
        <span
          className={cn(
            'text-right tabular-nums',
            // A row's columns set the width and may be too narrow for a long translation.
            !inRow && 'whitespace-nowrap',
            // One width for a dash and a short time, so the bars stay put when a limit resets.
            !summary && !inRow && 'min-w-[41px]'
          )}
        >
          {time ?? (Number.isFinite(usedPercent) ? <span aria-hidden>–</span> : null)}
        </span>
      </div>
    </UsageReadingTooltip>
  )
})
