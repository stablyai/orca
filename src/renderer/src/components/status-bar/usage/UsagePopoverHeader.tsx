import React from 'react'
import { RefreshCw } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { UsageOptionsMenu } from './UsageOptionsMenu'
import { UsageMachineIcon } from './UsageMachineIcon'
import type { UsageMachineView } from './use-usage-host-options'

/** Which hosts the usage popover lists: every paired host, or the focused workspace's (or the machine picked in Usage options). */
export type UsageHostView = 'all' | 'focused'

/** The usage popover's title row and host picker, shared by its views. */
export function UsagePopoverHeader({
  hostView,
  onHostViewChange,
  machine,
  isRefreshing,
  onRefresh,
  actionsAvailable = true
}: {
  /** Absent when there are no paired hosts to choose between. */
  hostView?: UsageHostView
  onHostViewChange?: (view: UsageHostView) => void
  /** The machine a single-host view shows; absent where every host is listed. */
  machine?: UsageMachineView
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
          <span className="truncate text-[11px]">
            {t('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')}
          </span>
          {machine ? <UsageMachineIcon machine={machine} /> : null}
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
      {hostView && onHostViewChange ? (
        <div className="flex px-3.5 pb-2.5">
          <HostViewSegments
            value={hostView}
            onChange={onHostViewChange}
            ariaLabel={t('usage.hostView.aria', 'Hosts shown')}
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
        </div>
      ) : null}
    </>
  )
}

function HostViewSegments({
  value,
  onChange,
  ariaLabel,
  options
}: {
  value: UsageHostView
  onChange: (value: UsageHostView) => void
  ariaLabel: string
  options: { value: UsageHostView; label: string; tooltip: string }[]
}): React.JSX.Element {
  const focusOption = (current: HTMLElement, next: UsageHostView) => {
    const menu = current.closest('[role="menu"]')
    requestAnimationFrame(() =>
      menu?.querySelector<HTMLElement>(`[data-usage-host-option="${next}"]`)?.focus()
    )
  }
  return (
    <div className="min-w-0 flex-1 rounded-md border border-border bg-background/50 p-0.5">
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(next) => {
          const match = options.find((option) => option.value === next)
          if (match) {
            onChange(match.value)
          }
        }}
        aria-label={ariaLabel}
        className="flex items-center"
      >
        {options.map((option, index) => (
          <Tooltip key={option.value}>
            <TooltipTrigger asChild>
              <DropdownMenuRadioItem
                value={option.value}
                variant="segment"
                data-usage-host-option={option.value}
                onSelect={(event) => {
                  event.preventDefault()
                  if (option.value !== value && event.currentTarget instanceof HTMLElement) {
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
