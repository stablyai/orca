import React from 'react'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  clampUsedPercent,
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  createPoolGroupLabelIndex,
  formatPoolGroupLabel,
  isGroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { UsageBar } from './usage-meter'
import { getUsageHealthTone, type UsageBarTone, type UsageHealthTone } from './usage-health-tone'
import { formatCompactResetDuration, formatWindowLabel } from './rate-limit-window-localized-label'
import { formatBareUsagePercentage } from './usage-percentage-label'

/**
 * One glanceable unit in the status bar: a short (session/5h) window over a long (weekly or
 * monthly) window. Antigravity gets one unit per model pool; Claude's Fable limit is its own unit.
 */
export type StackedUsageUnit = {
  key: string
  label: string
  /** Fable resets with the plan's week, so repeating its countdown is noise. */
  hideCountdown?: boolean
  short: RateLimitWindow | null
  long: RateLimitWindow | null
}

const WEEK_MINUTES = 7 * 24 * 60

/** Units for the stacked layout, or [] when the provider's shape doesn't fit it (named buckets). */
export function getStackedUsageUnits(p: ProviderRateLimits, t: Translate): StackedUsageUnit[] {
  if (p.buckets?.length) {
    const grouped = p.buckets.filter(isGroupedUsagePool)
    // Why: named, ungrouped buckets (Cursor, Copilot, Gemini models) are not short/long pairs.
    if (grouped.length === 0 || grouped.length !== p.buckets.length) {
      return []
    }
    const labels = createPoolGroupLabelIndex(p.buckets)
    const groups = new Map<string, typeof grouped>()
    for (const bucket of grouped) {
      groups.set(bucket.group, [...(groups.get(bucket.group) ?? []), bucket])
    }
    return [...groups].map(([group, buckets]) => {
      const sorted = [...buckets].sort((a, b) => a.windowMinutes - b.windowMinutes)
      const shortest = sorted[0]
      const longest = sorted.at(-1)!
      const single = sorted.length === 1
      return {
        key: group,
        label: formatPoolGroupLabel(group, labels),
        short: single ? (shortest.windowMinutes >= WEEK_MINUTES ? null : shortest) : shortest,
        long: single ? (longest.windowMinutes >= WEEK_MINUTES ? longest : null) : longest
      }
    })
  }
  // Why the busier one: a spent monthly blocks the plan even while the week is fine.
  const long =
    p.weekly && p.monthly
      ? clampUsedPercent(p.monthly.usedPercent) > clampUsedPercent(p.weekly.usedPercent)
        ? p.monthly
        : p.weekly
      : (p.weekly ?? p.monthly ?? null)
  const units: StackedUsageUnit[] = []
  if (p.session || long) {
    units.push({ key: 'plan', label: '', short: p.session, long })
  }
  if (p.fableWeekly) {
    units.push({
      key: 'fable',
      label: t('auto.components.status.bar.StatusBar.a79c64f87e', 'Fable'),
      hideCountdown: true,
      short: null,
      long: p.fableWeekly
    })
  }
  return units
}

/** The window closest to its limit; ties go to the long window, which takes longer to free up. */
function getTightestWindow(unit: StackedUsageUnit): RateLimitWindow | null {
  const { short, long } = unit
  if (!short || !long) {
    return short ?? long
  }
  return clampUsedPercent(short.usedPercent) > clampUsedPercent(long.usedPercent) ? short : long
}

/** The provider's most constrained unit, for the compact ring. */
export function getTightestStackedUnit(units: StackedUsageUnit[]): StackedUsageUnit | null {
  let best: StackedUsageUnit | null = null
  let bestUsed = -1
  for (const unit of units) {
    const tight = getTightestWindow(unit)
    const used = tight ? clampUsedPercent(tight.usedPercent) : -1
    if (used > bestUsed) {
      best = unit
      bestUsed = used
    }
  }
  return best
}

/** Resets the stacked layout counts down: only each unit's tightest window shows one. */
export function getStackedUsageResetTimestamps(units: StackedUsageUnit[]): (number | null)[] {
  return units.map((unit) =>
    unit.hideCountdown ? null : (getTightestWindow(unit)?.resetsAt ?? null)
  )
}

function windowCaption(window: RateLimitWindow, t: Translate, now: number | undefined): string {
  const label = formatWindowLabel(window.windowMinutes)
  const resetsAt = validResetAt(window.resetsAt)
  // Why: an untouched window has nothing to wait for, so its countdown is noise.
  if (resetsAt == null || now === undefined || clampUsedPercent(window.usedPercent) <= 0) {
    return label
  }
  return `${label} ${formatCompactResetDuration(resetsAt - now, t)}`
}

const BAR_SIZE = 'h-[4px] w-[36px] shrink-0'
// Why not bg-muted: it matches the status bar's own surface, so an empty bar would vanish.
const BAR_TRACK = 'bg-foreground/15'

/** Session bars stay neutral until they reach the warning level; then they warn like the rest. */
function sessionBarTone(usedPercent: number): UsageBarTone {
  return getUsageHealthTone(usedPercent) === 'healthy' ? 'neutral' : 'health'
}

/** Long-window bars use the details card's green/yellow/red; session bars see sessionBarTone. */
function StackedBars({
  unit,
  display
}: {
  unit: StackedUsageUnit
  display: UsagePercentageDisplay
}): React.JSX.Element {
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 flex-col justify-center gap-[2px]">
      {unit.short ? (
        <UsageBar
          usedPercent={clampUsedPercent(unit.short.usedPercent)}
          display={display}
          tone={sessionBarTone(unit.short.usedPercent)}
          className={BAR_SIZE}
          trackClassName={BAR_TRACK}
        />
      ) : null}
      {unit.long ? (
        <UsageBar
          usedPercent={clampUsedPercent(unit.long.usedPercent)}
          display={display}
          tone="health"
          className={BAR_SIZE}
          trackClassName={BAR_TRACK}
        />
      ) : null}
    </span>
  )
}

export function StackedUsageUnits({
  units,
  display,
  now
}: {
  units: StackedUsageUnit[]
  display: UsagePercentageDisplay
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {units.map((unit, index) => {
        const tight = getTightestWindow(unit)
        return (
          <React.Fragment key={unit.key}>
            {index > 0 ? (
              <span aria-hidden="true" className="mx-0.5 h-3 w-px shrink-0 bg-border" />
            ) : null}
            <span className="inline-flex shrink-0 items-center gap-1.5">
              {unit.label ? (
                <span className="max-w-[120px] truncate text-muted-foreground" title={unit.label}>
                  {unit.label}
                </span>
              ) : null}
              <StackedBars unit={unit} display={display} />
              {tight ? (
                <span className="tabular-nums">
                  <span className="font-medium text-foreground">
                    {formatBareUsagePercentage(tight.usedPercent, display, t)}
                  </span>
                  <span className="text-muted-foreground">{` ${windowCaption(tight, t, unit.hideCountdown ? undefined : now)}`}</span>
                </span>
              ) : null}
            </span>
          </React.Fragment>
        )
      })}
    </>
  )
}

const RING_STROKE: Record<UsageHealthTone, string> = {
  healthy: 'stroke-emerald-600 dark:stroke-emerald-500',
  warning: 'stroke-yellow-600 dark:stroke-yellow-500',
  urgent: 'stroke-red-500'
}

function RingArc({
  r,
  window,
  display,
  className
}: {
  r: number
  window: RateLimitWindow
  display: UsagePercentageDisplay
  className: string
}): React.JSX.Element {
  const circumference = 2 * Math.PI * r
  const filled = getDisplayedUsagePercentage(window.usedPercent, display) / 100
  return (
    <>
      <circle cx="7" cy="7" r={r} fill="none" strokeWidth="1.75" className="stroke-foreground/15" />
      {filled > 0 ? (
        <circle
          cx="7"
          cy="7"
          r={r}
          fill="none"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray={`${circumference * filled} ${circumference}`}
          transform="rotate(-90 7 7)"
          className={cn('transition-all duration-300', className)}
        />
      ) : null}
    </>
  )
}

function sessionRingStroke(usedPercent: number): string {
  const tone = getUsageHealthTone(usedPercent)
  return tone === 'healthy' ? 'stroke-foreground/70' : RING_STROKE[tone]
}

/** Compact mode: outer ring is the long window (health), inner ring the session window (neutral until it warns). */
export function StackedUsageRing({
  unit,
  display
}: {
  unit: StackedUsageUnit
  display: UsagePercentageDisplay
}): React.JSX.Element {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" className="shrink-0">
      {unit.long ? (
        <RingArc
          r={5.75}
          window={unit.long}
          display={display}
          className={RING_STROKE[getUsageHealthTone(unit.long.usedPercent)]}
        />
      ) : null}
      {unit.short ? (
        <RingArc
          r={unit.long ? 2.75 : 5.75}
          window={unit.short}
          display={display}
          className={sessionRingStroke(unit.short.usedPercent)}
        />
      ) : null}
    </svg>
  )
}
