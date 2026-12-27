import React, { createContext, useContext, useMemo } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '#shared/agent-usage/rate-limits/cursor-usage-buckets'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  createPoolGroupLabelIndex,
  formatPoolGroupLabel,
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

/** Whether the account list has a column for the model a limit belongs to. */
export const UsageListGroupedContext = createContext(false)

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

/** Limits as "5h ▬▬ 1h 12m", aligned with the other rows of the list; a model's name stands once, on its first limit. */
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
  const grouped = useContext(UsageListGroupedContext) && !summary
  const shown = sections.filter((section): section is UsageSection => Boolean(section.window))
  const poolLabels = createPoolGroupLabelIndex(limits.buckets ?? [])
  const week = t('auto.components.status.bar.StatusBar.5c938d39ac', 'wk')
  const shortLabel = ({ label, window }: UsageSection): string => {
    if (isGroupedUsagePool(window)) {
      const ownWindow = grouped || (summary && !isScopedUsageWindow(limits, window))
      const windowLabel =
        ownWindow && formatPoolRosterLabel({ ...window, group: '' }, poolLabels, t)
      return windowLabel || (grouped ? '' : formatPoolRosterLabel(window, poolLabels, t))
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
  const groupOf = (section: UsageSection | undefined): string | null =>
    section && isGroupedUsagePool(section.window) ? section.window.group : null

  return (
    <div
      data-usage-limits
      className={cn(
        'grid grid-cols-subgrid text-muted-foreground',
        summary ? 'col-span-full text-xs' : 'col-[3/-1] text-2xs @max-[320px]:col-[2/-1]',
        grouped && '@max-[320px]:pt-0.5',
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
        const group = grouped ? groupOf(section) : null
        const startsGroup = index === 0 || group !== groupOf(shown[index - 1])
        // A window the agent only names, such as "Requests per month", is too long for the short column.
        const isNamed = group !== null && !(section.window.windowMinutes > 0)
        const model = group !== null && startsGroup ? formatPoolGroupLabel(group, poolLabels) : ''
        return (
          <UsageLimitLine
            key={section.label}
            label={isNamed ? `${model} ${labels[index]}`.trim() : labels[index]}
            widest={widest}
            reading={formatUsageReading(limits, section, display, t, reason)}
            caption={caption}
            resetsIn={formatLocalizedResetDuration(resetsAt, now, intlLocale)}
            model={isNamed ? '' : model}
            place={!grouped ? 'plain' : group === null || isNamed ? 'spanning' : 'short'}
            spaced={grouped && startsGroup && index > 0}
            usedPercent={usedPercent}
            display={display}
            dimmed={dimmed}
            summary={summary}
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
  model,
  place,
  spaced,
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
  /** The model's name on its first limit, else empty. */
  model: string
  /** Whether the list has a model column, and whether the label fits beside it or takes its place too. */
  place: 'plain' | 'short' | 'spanning'
  /** The first limit of a further model. */
  spaced: boolean
  usedPercent: number
  display: UsagePercentageDisplay
  dimmed: boolean
  summary: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const spoken = [reading, caption].filter(Boolean).join(', ')
  const inColumns = place !== 'plain'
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
        inColumns
          ? cn(
              'mt-px w-11 @max-[320px]:w-[45px] @max-[215px]:col-span-full @max-[215px]:row-start-2 @max-[215px]:w-full!',
              dimmed && 'opacity-50'
            )
          : '@max-[240px]:col-span-full @max-[240px]:row-start-2 @max-[240px]:w-full!',
        !summary && !inColumns && 'w-12',
        getDisplayedUsagePercentage(usedPercent, display) > 0 && '[&>span]:min-w-1'
      )}
    />
  ) : (
    <span>{formatBareUsagePercentage(usedPercent, display, t)}</span>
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
          'col-span-full grid grid-cols-subgrid items-center',
          summary
            ? 'min-h-5 py-0.5'
            : inColumns
              ? 'min-h-[15px] leading-[15px] @max-[215px]:pb-[3px]'
              : 'min-h-4 @max-[240px]:pb-[3px]',
          spaced && 'mt-2',
          dimmed && !inColumns && 'opacity-50'
        )}
      >
        {inColumns ? (
          <>
            {place === 'short' ? (
              <span className="text-right wrap-anywhere @max-[320px]:text-left">{model}</span>
            ) : null}
            <span
              data-usage-label
              className={cn(
                '-ml-0.5 @max-[320px]:ml-0.5',
                place === 'spanning' &&
                  'col-span-2 w-20 min-w-full text-right wrap-anywhere @max-[320px]:ml-0 @max-[320px]:w-0 @max-[320px]:text-left'
              )}
            >
              {label}
            </span>
            {bar}
          </>
        ) : (
          // Every label is as wide as the account's widest, so its bars wrap below their labels together.
          <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 @max-[240px]:contents">
            <span
              data-usage-label
              data-widest={widest}
              className="min-w-0 text-right wrap-anywhere after:invisible after:block after:h-0 after:overflow-hidden after:whitespace-pre after:content-[attr(data-widest)] @max-[240px]:text-left"
            >
              {label}
            </span>
            {bar}
          </span>
        )}
        <span
          className={cn(
            'text-right whitespace-nowrap tabular-nums',
            // One width for a dash and a short time, so the bars stay put when a limit resets.
            !summary && 'min-w-[41px]',
            inColumns && '-ml-0.5 @max-[320px]:ml-0.5'
          )}
        >
          {time ?? (Number.isFinite(usedPercent) ? <span aria-hidden>–</span> : null)}
        </span>
      </div>
    </UsageReadingTooltip>
  )
})
