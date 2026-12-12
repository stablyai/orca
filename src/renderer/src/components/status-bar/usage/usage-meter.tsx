import React from 'react'
import { ArrowUpDown, Gauge } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../store'
import {
  getDisplayedUsagePercentage,
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatBareUsagePercentage } from './usage-percentage-label'
import { usageBarClass, type UsageBarTone } from './usage-health-tone'

/** Expected displayed % at a uniform burn rate across the window, or null if out of range. */
export function getUsagePacePercentage(
  window: Pick<RateLimitWindow, 'windowMinutes' | 'resetsAt'>,
  display: UsagePercentageDisplay,
  now: number
): number | null {
  const resetsAt = validResetAt(window.resetsAt)
  if (resetsAt === null || !Number.isFinite(window.windowMinutes) || window.windowMinutes <= 0) {
    return null
  }
  const windowMs = window.windowMinutes * 60_000
  const remainingMs = resetsAt - now
  if (remainingMs <= 0 || remainingMs >= windowMs) {
    return null
  }
  const expectedUsedPercent = ((windowMs - remainingMs) / windowMs) * 100
  return display === 'used' ? expectedUsedPercent : 100 - expectedUsedPercent
}

/**
 * Track stays neutral; the fill is the displayed %. Only a provider's details card passes
 * tone="health" to color the fill by consumption; everywhere else it stays grey.
 */
export function UsageBar({
  usedPercent,
  display,
  tone = 'plain',
  className,
  trackClassName = 'bg-muted',
  pacePercent,
  inverted = false
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  tone?: UsageBarTone
  className?: string
  trackClassName?: string
  pacePercent?: number | null
  inverted?: boolean
}): React.JSX.Element {
  const showPace = useAppStore((s) => s.showUsagePaceMarker)
  const hasPace =
    showPace &&
    pacePercent != null &&
    Number.isFinite(pacePercent) &&
    pacePercent > 0 &&
    pacePercent < 100
  const borderClass = showPace
    ? inverted
      ? 'border border-background/25'
      : 'border border-foreground/15'
    : undefined
  const paceClass = inverted ? 'bg-background/75' : 'bg-foreground/65'
  return (
    <span
      data-usage-bar
      className={cn(
        'relative block overflow-hidden rounded-full',
        trackClassName,
        borderClass,
        className
      )}
    >
      <span
        className={`block h-full rounded-full transition-all duration-300 ${usageBarClass(usedPercent, tone)}`}
        style={{ width: `${getDisplayedUsagePercentage(usedPercent, display)}%` }}
      />
      {hasPace ? (
        <span
          aria-hidden="true"
          data-usage-pace-marker
          className={cn(
            'pointer-events-none absolute inset-y-0 w-px -translate-x-1/2',
            paceClass
          )}
          style={{ left: `${pacePercent}%` }}
        />
      ) : null}
    </span>
  )
}

/** Bare "86%" in the surrounding text color; the Used/Left column header names what it counts. */
export function UsageValue({
  usedPercent,
  display,
  className
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className={cn('tabular-nums', className)}>
      {formatBareUsagePercentage(usedPercent, display, t)}
    </span>
  )
}

export function useUsageDisplayLabel(display: UsagePercentageDisplay): string {
  const t = useTranslate()
  return display === 'used'
    ? t('auto.components.status.bar.AccountSwitchList.used', 'Used')
    : t('auto.components.status.bar.AccountSwitchList.left', 'Left')
}

function UsagePaceToggle({ asMenuItem = false }: { asMenuItem?: boolean }): React.JSX.Element {
  const t = useTranslate()
  const showPace = useAppStore((s) => s.showUsagePaceMarker)
  const setShowPace = useAppStore((s) => s.setShowUsagePaceMarker)
  const actionLabel = showPace
    ? t(
        'auto.components.status.bar.UsagePaceToggle.hide',
        'Hide uniform pace marker and bar border'
      )
    : t(
        'auto.components.status.bar.UsagePaceToggle.show',
        'Show uniform pace marker and bar border'
      )
  const button = (
    <Button
      type="button"
      variant="muted-field-icon"
      size="icon-xs"
      title={actionLabel}
      aria-label={actionLabel}
      aria-pressed={asMenuItem ? undefined : showPace}
      data-active={showPace ? 'true' : undefined}
      data-usage-pace-toggle={showPace ? 'on' : 'off'}
      onClick={asMenuItem ? undefined : () => setShowPace(!showPace)}
    >
      <Gauge aria-hidden="true" className="size-3.5" />
    </Button>
  )
  if (!asMenuItem) {
    return button
  }
  return (
    <DropdownMenuItem
      asChild
      onSelect={(event) => {
        event.preventDefault()
        setShowPace(!showPace)
      }}
    >
      {button}
    </DropdownMenuItem>
  )
}

/**
 * "Used ⇅" / "Left ⇅" column header (with its pace-marker toggle to the left) that flips persisted
 * UI settings. Inside a menu each control must be a menu item so Radix Tab navigation reaches it.
 */
export function UsageDisplayToggle({
  asMenuItem = false
}: {
  asMenuItem?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const setDisplay = useAppStore((s) => s.setUsagePercentageDisplay)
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
  const displayControl = asMenuItem ? (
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
  ) : (
    button
  )
  return (
    <div className="flex shrink-0 items-center gap-1">
      <UsagePaceToggle asMenuItem={asMenuItem} />
      {displayControl}
    </div>
  )
}
