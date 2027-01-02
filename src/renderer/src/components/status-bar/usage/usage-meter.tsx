import React, { createContext, useContext } from 'react'
import { ArrowUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { computeUsagePace, type UsagePaceWindow } from '#shared/agent-usage/display/usage-pace'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import { formatUsagePaceTitle } from './usage-pace-title'
import { formatBareUsagePercentage } from './usage-percentage-label'
import { usageFill, type UsageBarTone } from './usage-health-tone'
import { appStoreActions } from '@/store/actions'

/** Whether a spent limit draws a full red bar in Left too: account popover and Settings, not chat. */
export const FullSpentBarContext = createContext(false)

/**
 * Track stays neutral; the fill is the displayed %. Only account cards and rows pass tone="health"
 * to color the fill by consumption; everywhere else it stays grey. No number leaves the space empty.
 */
export function UsageBar({
  usedPercent,
  display,
  tone = 'plain',
  paceWindow,
  now,
  showPaceTitle = true,
  inverted = false,
  className,
  trackClassName = 'bg-muted',
  fillClassName
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  tone?: UsageBarTone
  paceWindow?: UsagePaceWindow | null
  now?: number
  showPaceTitle?: boolean
  inverted?: boolean
  className?: string
  trackClassName?: string
  fillClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const fill = usageFill(usedPercent, display, tone, useContext(FullSpentBarContext))
  const pace =
    fill && paceWindow && now !== undefined
      ? computeUsagePace({ ...paceWindow, usedPercent }, now, display)
      : null
  const paceTitle = pace && showPaceTitle ? formatUsagePaceTitle(pace, display, t) : undefined

  return (
    <span
      data-usage-bar
      title={paceTitle}
      className={cn('relative block rounded-full', fill && trackClassName, className)}
    >
      {fill ? (
        <span className="block h-full w-full overflow-hidden rounded-full">
          <span
            className={cn(
              'block h-full rounded-full transition-all duration-300 motion-reduce:transition-none',
              fillClassName ?? fill.className
            )}
            style={{ width: `${fill.width}%` }}
          />
        </span>
      ) : null}
      {pace ? (
        <span
          data-usage-pace
          aria-hidden="true"
          className={cn(
            'absolute -inset-y-[1.5px] w-[1.5px] -translate-x-1/2 rounded-full ring-1 transition-[left] duration-300 motion-reduce:transition-none',
            inverted ? 'bg-background/85 ring-foreground/80' : 'bg-foreground/80 ring-background/80'
          )}
          style={{ left: `${pace.markerPercent}%` }}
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

function useUsageDisplayLabel(display: UsagePercentageDisplay): string {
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
