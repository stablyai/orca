import React from 'react'
import { ArrowUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  getDisplayedUsagePercentage,
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  evaluateUsagePace,
  formatUsagePaceDelta,
  getUsagePaceBarFillStyle,
  getUsagePaceBarMarkerPercent,
  getUsagePaceTextStyle
} from '@/lib/usage-pace'
import { formatBareUsagePercentage } from './usage-percentage-label'
import { formatResetsInCaption } from './usage-reset-caption'
import { usageBarClass, type UsageBarTone } from './usage-health-tone'
import { appStoreActions } from '@/store/actions'

/**
 * Track stays neutral; the fill is the displayed %. When `tone="pace"` and a `window` are
 * provided, the fill uses the continuous time-aware pace spectrum and renders a white vertical
 * reset-pace marker along the track (right-to-left tank countdown in `remaining` mode).
 */
export function UsageBar({
  usedPercent,
  display,
  tone = 'plain',
  window,
  now,
  className,
  trackClassName = 'bg-muted'
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  tone?: UsageBarTone | 'pace'
  window?: RateLimitWindow | null
  now?: number
  className?: string
  trackClassName?: string
}): React.JSX.Element {
  const widthPercent = getDisplayedUsagePercentage(usedPercent, display)
  const pace =
    tone === 'pace' && window
      ? evaluateUsagePace(window, now)
      : tone === 'pace'
        ? evaluateUsagePace({ usedPercent, windowMinutes: 0, resetsAt: null }, now)
        : null
  const markerPercent = pace ? getUsagePaceBarMarkerPercent(pace, display) : null

  if (pace) {
    return (
      <span data-usage-bar className={cn('relative block', className)}>
        <span className={cn('block h-full w-full overflow-hidden rounded-full', trackClassName)}>
          <span
            className="block h-full rounded-full transition-all duration-300"
            style={getUsagePaceBarFillStyle(pace.color, widthPercent)}
          />
        </span>
        {markerPercent !== null ? (
          <span
            data-usage-reset-marker=""
            aria-hidden="true"
            className="usage-pace-marker pointer-events-none absolute -inset-y-px w-[2px] -translate-x-1/2 rounded-full"
            style={{ left: `${markerPercent}%` }}
          />
        ) : null}
      </span>
    )
  }

  return (
    <span
      data-usage-bar
      className={cn('block overflow-hidden rounded-full', trackClassName, className)}
    >
      <span
        className={`block h-full rounded-full transition-all duration-300 ${usageBarClass(usedPercent, tone === 'health' ? 'health' : 'plain')}`}
        style={{ width: `${widthPercent}%` }}
      />
    </span>
  )
}

/** Bare "86%" colored by pace when a window is provided, or in the surrounding text color otherwise. */
export function UsageValue({
  usedPercent,
  display,
  window,
  now,
  inverted = false,
  className
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  window?: RateLimitWindow | null
  now?: number
  inverted?: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const pace = window ? evaluateUsagePace(window, now) : null
  return (
    <span
      className={cn(
        'tabular-nums',
        className,
        pace ? (inverted ? 'usage-pace-text-inverted' : 'usage-pace-text') : undefined
      )}
      style={pace ? getUsagePaceTextStyle(pace.color) : undefined}
    >
      {formatBareUsagePercentage(usedPercent, display, t)}
    </span>
  )
}

/** Compact pace surplus/deficit indicator (e.g. "+12%" / "-3%") colored on the continuous scale. */
export function UsagePaceDelta({
  window,
  now,
  inverted = false,
  className
}: {
  window: RateLimitWindow | null | undefined
  now?: number
  inverted?: boolean
  className?: string
}): React.JSX.Element | null {
  if (!window) {
    return null
  }
  const pace = evaluateUsagePace(window, now)
  const label = formatUsagePaceDelta(pace.surplusDelta)
  if (!label) {
    return null
  }
  return (
    <span
      data-usage-pace-delta=""
      className={cn(
        'tabular-nums',
        inverted ? 'usage-pace-text-inverted' : 'usage-pace-text',
        className
      )}
      style={getUsagePaceTextStyle(pace.color)}
    >
      {label}
    </span>
  )
}

export function ProviderRateLimitWindowSection({
  window,
  label,
  textClass,
  mutedClass,
  emptyBarClass,
  inverted,
  usagePercentageDisplay,
  now,
  blockedReason
}: {
  window: RateLimitWindow | null
  label: string
  textClass: string
  mutedClass: string
  emptyBarClass: string
  inverted: boolean
  usagePercentageDisplay: UsagePercentageDisplay
  now: number
  /** Set while a spent window blocks this one; null once that window's known reset has passed. */
  blockedReason?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!window) {
    return null
  }
  const caption = formatResetsInCaption(window.resetsAt, now, intlLocale, t)
  const isBlocked = blockedReason !== undefined

  return (
    <div
      className={`space-y-1.5 ${isBlocked ? 'opacity-50' : ''}`}
      data-usage-window={label}
      title={blockedReason ?? undefined}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate">
          <span className={`font-semibold ${textClass}`}>
            {formatCursorUsageBucketLabel(label, t)}
          </span>
          {caption ? <span className={mutedClass}>{` · ${caption}`}</span> : null}
          {!isBlocked ? (
            <UsagePaceDelta window={window} now={now} inverted={inverted} className="ml-1.5" />
          ) : null}
        </span>
        <UsageValue
          usedPercent={window.usedPercent}
          display={usagePercentageDisplay}
          window={isBlocked ? undefined : window}
          now={now}
          inverted={inverted}
          className={`shrink-0 font-semibold ${textClass}`}
        />
      </div>
      <UsageBar
        usedPercent={window.usedPercent}
        display={usagePercentageDisplay}
        tone={isBlocked ? 'plain' : 'pace'}
        window={window}
        now={now}
        className="h-[7px] w-full"
        trackClassName={emptyBarClass}
      />
    </div>
  )
}

export function useUsageDisplayLabel(display: UsagePercentageDisplay): string {
  const t = useTranslate()
  return display === 'used'
    ? t('auto.components.status.bar.AccountSwitchList.used', 'Used')
    : t('auto.components.status.bar.AccountSwitchList.left', 'Left')
}

/**
 * "Used ⇅" / "Left ⇅" column header that flips the persisted setting Settings also edits.
 * Inside a menu it must be a menu item: Radix menus swallow Tab, so a plain button is unreachable.
 */
export function UsageDisplayToggle({
  asMenuItem = false
}: {
  asMenuItem?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const setDisplay = appStoreActions.setUsagePercentageDisplay
  const label = useUsageDisplayLabel(display)
  const next: UsagePercentageDisplay = display === 'used' ? 'remaining' : 'used'
  const actionLabel =
    next === 'remaining'
      ? t('auto.components.status.bar.UsageDisplayToggle.showRemaining', 'Show remaining usage')
      : t('auto.components.status.bar.UsageDisplayToggle.showUsed', 'Show used usage')
  const button = (
    <Button
      type="button"
      variant="muted-field-icon"
      size="xs"
      title={actionLabel}
      // Why not aria-label: the accessible name must contain the visible "Used"/"Left" (WCAG 2.5.3).
      aria-description={actionLabel}
      data-usage-display-toggle={display}
      onClick={asMenuItem ? undefined : () => setDisplay(next)}
    >
      {label}
      <ArrowUpDown aria-hidden="true" className="size-3" />
    </Button>
  )
  if (!asMenuItem) {
    return button
  }
  return (
    <DropdownMenuItem
      asChild
      onSelect={(event) => {
        // Why: keep the menu open so the flipped numbers are visible right away.
        event.preventDefault()
        setDisplay(next)
      }}
    >
      {button}
    </DropdownMenuItem>
  )
}
