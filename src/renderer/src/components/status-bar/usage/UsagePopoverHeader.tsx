import React from 'react'
import { RefreshCw } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { UsageOptionsMenu } from './UsageOptionsMenu'
import { UsageMachineIcon } from './UsageMachineIcon'
import type { UsageMachineView } from './use-usage-host-options'

/** Which hosts the usage popover lists: every paired host, or the focused workspace's (or the machine picked in Usage options). */
export type UsageHostView = 'all' | 'focused'

/** The usage popover's title row, view picker and density picker, shared by its views. */
export function UsagePopoverHeader({
  hostView,
  onHostViewChange,
  machine,
  statusBarUsageMode,
  onStatusBarUsageModeChange,
  isRefreshing,
  onRefresh,
  actionsAvailable = true
}: {
  /** Absent when there are no paired hosts to choose between. */
  hostView?: UsageHostView
  onHostViewChange?: (view: UsageHostView) => void
  /** The machine a single-host view shows; absent where every host is listed. */
  machine?: UsageMachineView
  statusBarUsageMode: StatusBarUsageMode
  onStatusBarUsageModeChange: (mode: StatusBarUsageMode) => void
  isRefreshing: boolean
  onRefresh: () => void
  actionsAvailable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="text-[13px] font-semibold text-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
          </span>
          {machine ? <UsageMachineIcon machine={machine} /> : null}
          <span className="truncate text-[11px]">
            · {t('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')}
          </span>
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault()
              onRefresh()
            }}
            disabled={!actionsAvailable}
            aria-label={t('auto.components.status.bar.StatusBar.3325d996cb', 'Refresh rate limits')}
            className="size-5 justify-center p-0"
          >
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
          </DropdownMenuItem>
        </div>
        <UsageOptionsMenu machine={machine} />
      </div>
      <div className="flex gap-2 px-3.5 pb-2.5">
        {hostView && onHostViewChange ? (
          <MenuSegments
            value={hostView}
            onChange={(value) => {
              if (value === 'all' || value === 'focused') {
                onHostViewChange(value)
              }
            }}
            ariaLabel={t('usage.hostView.aria', 'Hosts shown')}
            hostPicker
            options={[
              {
                value: 'all',
                label: t('usage.hostView.all', 'All hosts'),
                tooltip: t('usage.hostView.allTooltip', 'This computer and every paired host')
              },
              {
                value: 'focused',
                label: t('usage.hostView.focused', 'Focused host'),
                tooltip: t(
                  'usage.hostView.focusedTooltip',
                  'The host the focused workspace runs on, or the machine picked in Usage options'
                )
              }
            ]}
          />
        ) : null}
        <MenuSegments
          value={statusBarUsageMode}
          onChange={(value) => {
            if (value === 'compact' || value === 'verbose') {
              onStatusBarUsageModeChange(value)
            }
          }}
          ariaLabel={t(
            'auto.components.status.bar.UsageRosterPanel.footerDetailAria',
            'Usage footer detail'
          )}
          options={[
            {
              value: 'verbose',
              label: t('auto.components.status.bar.UsageRosterPanel.detailed', 'Detailed'),
              tooltip: t(
                'auto.components.status.bar.UsageRosterPanel.detailedTooltip',
                'Full usage with bars, labels, and percentages'
              )
            },
            {
              value: 'compact',
              label: t('auto.components.status.bar.UsageRosterPanel.compact', 'Compact'),
              tooltip: t(
                'auto.components.status.bar.UsageRosterPanel.compactTooltip',
                'Condensed usage: one summary per provider'
              )
            }
          ]}
        />
      </div>
    </>
  )
}

function MenuSegments({
  value,
  onChange,
  ariaLabel,
  options,
  hostPicker = false
}: {
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  options: { value: string; label: string; tooltip: string }[]
  hostPicker?: boolean
}): React.JSX.Element {
  const segment = hostPicker ? 'host' : 'density'
  const focusOption = (current: HTMLElement, next: string) => {
    const menu = current.closest('[role="menu"]')
    requestAnimationFrame(() =>
      menu
        ?.querySelector<HTMLElement>(
          `[data-usage-segment="${segment}"][data-usage-option="${next}"]`
        )
        ?.focus()
    )
  }
  return (
    <div className="min-w-0 flex-1 rounded-md border border-border bg-background/50 p-0.5">
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={onChange}
        aria-label={ariaLabel}
        className="flex items-center"
      >
        {options.map((option, index) => (
          <Tooltip key={option.value}>
            <TooltipTrigger asChild>
              <DropdownMenuRadioItem
                value={option.value}
                variant="segment"
                data-usage-segment={segment}
                data-usage-option={option.value}
                onSelect={(event) => {
                  event.preventDefault()
                  if (
                    hostPicker &&
                    option.value !== value &&
                    event.currentTarget instanceof HTMLElement
                  ) {
                    focusOption(event.currentTarget, option.value)
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                    return
                  }
                  event.preventDefault()
                  event.stopPropagation()
                  const step = event.key === 'ArrowRight' ? 1 : -1
                  const next = options[(index + step + options.length) % options.length]
                  onChange(next.value)
                  focusOption(event.currentTarget, next.value)
                }}
              >
                {option.label}
              </DropdownMenuRadioItem>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {option.tooltip}
            </TooltipContent>
          </Tooltip>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  )
}
