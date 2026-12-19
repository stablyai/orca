import React from 'react'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { UsageHeaderRefreshButton, UsageOptionsMenu } from './UsageOptionsMenu'
import { UsageMachineSwitcher } from './UsageMachineSwitcher'
import type { UsageMachineView } from './use-usage-host-options'

/** Which hosts the usage popover lists: every paired host, or the focused workspace's (or the machine picked in the header). */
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
  const showMachineSwitcher =
    machine !== undefined && (machine.hasOtherMachines || machine.pickedHostId !== null)
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <span className="shrink-0 text-[13px] font-semibold text-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
          </span>
          {showMachineSwitcher && machine ? (
            <UsageMachineSwitcher machine={machine} />
          ) : (
            <span className="truncate text-[11px]">
              · {t('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <UsageHeaderRefreshButton
            disabled={!actionsAvailable}
            isRefreshing={isRefreshing}
            onRefresh={onRefresh}
          />
          <UsageOptionsMenu />
        </div>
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
                  'The host the focused workspace runs on, or the machine picked above'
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
