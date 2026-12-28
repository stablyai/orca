import React from 'react'
import { ArrowUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatBareUsagePercentage, formatUsagePercentageLabel } from './usage-percentage-label'
import { usageBarClass, type UsageBarTone } from './usage-health-tone'
import { appStoreActions } from '@/store/actions'
import { useUsagePercentageDisplay } from './use-usage-percentage-display'

/**
 * Track stays neutral; the fill is the displayed %. Only a provider's details card passes
 * tone="health" to color the fill by consumption; everywhere else it stays grey.
 */
export function UsageBar({
  usedPercent,
  display,
  tone = 'plain',
  className,
  trackClassName = 'bg-muted'
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  tone?: UsageBarTone
  className?: string
  trackClassName?: string
}): React.JSX.Element {
  return (
    <span
      data-usage-bar
      className={cn('block overflow-hidden rounded-full', trackClassName, className)}
    >
      <span
        className={`block h-full rounded-full transition-all duration-300 ${usageBarClass(usedPercent, tone)}`}
        style={{ width: `${getDisplayedUsagePercentage(usedPercent, display)}%` }}
      />
    </span>
  )
}

/** Bare "86%" in the surrounding text color; the Used/Left column header names what it counts. */
export function UsageValue({
  usedPercent,
  display,
  className,
  showUnit = false
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  className?: string
  /** Set when neighbouring values count differently, so no shared header can name the unit. */
  showUnit?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const format = showUnit ? formatUsagePercentageLabel : formatBareUsagePercentage
  return <span className={cn('tabular-nums', className)}>{format(usedPercent, display, t)}</span>
}

export function useUsageDisplayLabel(display: UsagePercentageDisplay): string {
  const t = useTranslate()
  return display === 'used'
    ? t('auto.components.status.bar.AccountSwitchList.used', 'Used')
    : t('auto.components.status.bar.AccountSwitchList.left', 'Left')
}

/**
 * "Used ⇅" / "Left ⇅" column header that flips this provider's persisted choice.
 * Inside a menu it must be a menu item: Radix menus swallow Tab, so a plain button is unreachable.
 */
export function UsageDisplayToggle({
  provider,
  asMenuItem = false
}: {
  provider: string
  asMenuItem?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const display = useUsagePercentageDisplay(provider)
  const fallback = useAppStoreKey('usagePercentageDisplay')
  // Choosing the default again drops the override, so the provider keeps following Settings.
  const setDisplay = (value: UsagePercentageDisplay): void =>
    appStoreActions.setProviderUsagePercentageDisplay(provider, value === fallback ? null : value)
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
