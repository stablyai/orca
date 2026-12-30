import React, { useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Laptop, LocateFixed, Search, Server } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { appStoreActions } from '@/store/actions'
import { normalizeUsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { OPTIONS_MENU_ATTR, useTriggerMenuItem } from './UsageOptionsMenu'
import { useUsageMachineOptions, type UsageMachineView } from './use-usage-host-options'

const COLLISION_PADDING = { top: 8, bottom: 32, left: 8, right: 8 } as const
const SEARCH_THRESHOLD = 6
const OPTION_CLS =
  'flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-[5px] px-2 py-1.5 text-left text-xs text-foreground outline-none'

/** Borderless header host switcher: Follow active workspace, then real machine names with subtle badges. */
export function UsageMachineSwitcher({
  machine,
  iconOnly = false,
  onBeforeChange
}: {
  machine: UsageMachineView
  /** The Resources tab row's icon button, named in its tooltip; otherwise the usage dropdown's menu item. */
  iconOnly?: boolean
  /** Runs before a different pick is saved, while the old machine's rows are still drawn. */
  onBeforeChange?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(0)
  const hasOpened = useLatchedOpen(open)
  const { shownHostId, shownLabel } = machine

  const handleOpenChange = (next: boolean): void => {
    setOpen(next)
    if (next) {
      setQuery('')
      setFocusedIndex(0)
    }
  }
  const triggerItem = useTriggerMenuItem(handleOpenChange)
  const isLocal = shownHostId === LOCAL_EXECUTION_HOST_ID
  // Why not hide it: an unresolved followed machine would drop keyboard focus out of the open popover.
  const resolvedLabel = shownHostId ? shownLabel : null
  const HostIcon = !resolvedLabel ? LocateFixed : isLocal ? Laptop : Server
  const triggerLabel =
    resolvedLabel ||
    t('settings.general.defaultWorktreeHost.automaticDetail', 'Follow active workspace')
  const machineAriaLabel = t('auto.components.status.bar.UsageOptionsMenu.machine', 'Machine')
  const trigger = (
    <PopoverTrigger asChild>
      <button
        type="button"
        data-usage-machine-trigger=""
        aria-haspopup="listbox"
        aria-label={`${machineAriaLabel}: ${triggerLabel}`}
        title={iconOnly ? undefined : triggerLabel}
        className={cn(
          'inline-flex h-[22px] min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-[11.5px] font-medium transition-colors',
          'hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:outline-none',
          'aria-expanded:bg-accent aria-expanded:text-foreground',
          isLocal || iconOnly ? 'text-muted-foreground' : 'text-foreground',
          iconOnly && 'h-6 gap-0.5 rounded-md px-1'
        )}
      >
        <HostIcon className="size-3.5 shrink-0" aria-hidden />
        {iconOnly ? null : <span className="min-w-0 truncate">{triggerLabel}</span>}
        <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
      </button>
    </PopoverTrigger>
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {iconOnly ? (
        // Why: an open picker owns Escape; a tooltip layered over it would take it.
        <Tooltip open={tooltipOpen && !open} onOpenChange={setTooltipOpen}>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {triggerLabel}
          </TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuItem asChild {...triggerItem}>
          {trigger}
        </DropdownMenuItem>
      )}
      {hasOpened ? (
        <UsageMachinePickerContent
          machine={machine}
          align={iconOnly ? 'end' : 'start'}
          query={query}
          focusedIndex={focusedIndex}
          onQueryChange={(next) => {
            setQuery(next)
            setFocusedIndex(next.trim() ? 1 : 0)
          }}
          onFocusIndex={setFocusedIndex}
          onClose={() => setOpen(false)}
          onBeforeChange={onBeforeChange}
        />
      ) : null}
    </Popover>
  )
}

function UsageMachinePickerContent({
  machine,
  align,
  query,
  focusedIndex,
  onQueryChange,
  onFocusIndex,
  onClose,
  onBeforeChange
}: {
  machine: UsageMachineView
  align: 'start' | 'end'
  query: string
  focusedIndex: number
  onQueryChange: (value: string) => void
  onFocusIndex: (index: number) => void
  onClose: () => void
  onBeforeChange?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const listboxId = useId()
  const options = useUsageMachineOptions(machine.pickedHostId, machine.followHostId)
  const listRef = useRef<HTMLDivElement>(null)
  const showSearch = options.length > SEARCH_THRESHOLD
  const normalizedQuery = showSearch ? query.trim().toLowerCase() : ''

  const filtered = useMemo(() => {
    if (!normalizedQuery) {
      return options
    }
    const searchQuery = toComposedSearchQuery(normalizedQuery)
    return options.filter((option) =>
      includesComposedSearchText(option.label.toLowerCase(), searchQuery)
    )
  }, [options, normalizedQuery])
  const totalItems = filtered.length + 1
  const clampedIndex = totalItems > 0 ? Math.min(focusedIndex, totalItems - 1) : -1
  const activeDescendantId = clampedIndex >= 0 ? `${listboxId}-opt-${clampedIndex}` : undefined

  const handleSelect = (hostId: ExecutionHostId | null): void => {
    const next = normalizeUsageMachine(hostId)
    if (next !== machine.pickedHostId) {
      onBeforeChange?.()
    }
    appStoreActions.setUsageMachine(next)
    onClose()
  }

  const focusOption = (next: number): void => {
    onFocusIndex(next)
    const row = listRef.current?.querySelectorAll('[role="option"]')[next]
    if (row instanceof HTMLElement) {
      row.scrollIntoView({ block: 'nearest' })
      if (!showSearch) {
        row.focus()
      }
    }
  }

  const moveFocus = (delta: number): void => {
    if (totalItems === 0) {
      return
    }
    const base = Math.max(clampedIndex, 0)
    focusOption((base + delta + totalItems) % totalItems)
  }

  const activateFocused = (): void => {
    if (clampedIndex < 0) {
      return
    }
    if (clampedIndex === 0) {
      handleSelect(null)
      return
    }
    const target = filtered[clampedIndex - 1]
    if (target) {
      handleSelect(target.hostId)
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    // Why: Enter or arrows that commit an IME candidate must not pick or move between machines.
    if (isImeOwnedKeyboardEvent(event)) {
      return
    }
    const inSearchInput = event.target instanceof HTMLInputElement
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(-1)
    } else if (event.key === 'Home' && !inSearchInput && totalItems > 0) {
      event.preventDefault()
      focusOption(0)
    } else if (event.key === 'End' && !inSearchInput && totalItems > 0) {
      event.preventDefault()
      focusOption(totalItems - 1)
    } else if (event.key === 'Enter' || (event.key === ' ' && !inSearchInput)) {
      if (inSearchInput && normalizedQuery !== '' && filtered.length === 0) {
        event.preventDefault()
      } else if (clampedIndex >= 0) {
        event.preventDefault()
        activateFocused()
      }
    }
  }

  const filterPlaceholder = t(
    'auto.components.status.bar.UsageMachineSwitcher.filterPlaceholder',
    'Filter machines…'
  )

  return (
    <PopoverContent
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      {...OPTIONS_MENU_ATTR}
      data-usage-machine-picker=""
      tone="panel"
      side="bottom"
      align={align}
      sideOffset={5}
      collisionPadding={COLLISION_PADDING}
      className="z-[80] w-[268px] max-w-[calc(100vw-2rem)]"
      onKeyDown={handleKeyDown}
      onEscapeKeyDown={(event) => {
        event.stopPropagation()
      }}
    >
      {showSearch ? (
        <div className="flex items-center gap-[7px] border-b border-border/70 px-3 py-1.5 text-muted-foreground">
          <span className="inline-flex size-[13px] shrink-0 items-center justify-center">
            <Search className="size-[13px]" aria-hidden />
          </span>
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={filterPlaceholder}
            aria-label={filterPlaceholder}
            aria-controls={listboxId}
            aria-activedescendant={activeDescendantId}
            className="w-full min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 outline-none"
          />
        </div>
      ) : null}
      <div
        id={listboxId}
        ref={listRef}
        role="listbox"
        aria-label={t('auto.components.status.bar.UsageOptionsMenu.machine', 'Machine')}
        aria-activedescendant={showSearch ? undefined : activeDescendantId}
        className="scrollbar-sleek max-h-[224px] overflow-x-hidden overflow-y-auto overscroll-contain p-1"
      >
        <button
          id={`${listboxId}-opt-0`}
          type="button"
          role="option"
          aria-selected={machine.pickedHostId === null}
          data-machine-option="follow"
          onMouseEnter={() => onFocusIndex(0)}
          onFocus={() => onFocusIndex(0)}
          onClick={() => handleSelect(null)}
          className={cn(
            OPTION_CLS,
            clampedIndex === 0 && 'bg-accent',
            machine.pickedHostId === null && 'font-medium'
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-[7px] overflow-hidden">
            <span className="inline-flex size-[13px] shrink-0 items-center justify-center text-muted-foreground">
              <LocateFixed className="size-[13px]" aria-hidden />
            </span>
            <span className="min-w-0 truncate">
              {t('settings.general.defaultWorktreeHost.automaticDetail', 'Follow active workspace')}
            </span>
          </span>
          <span className="inline-flex size-[13px] shrink-0 items-center justify-center text-foreground">
            {machine.pickedHostId === null ? <Check className="size-[13px]" aria-hidden /> : null}
          </span>
        </button>
        <div role="separator" className="-mx-1 my-[5px] h-px bg-menu-separator" />
        {filtered.length === 0 ? (
          <div className="px-2.5 py-3 text-center text-[11.5px] text-muted-foreground">
            {t(
              'auto.components.status.bar.UsageMachineSwitcher.noMachines',
              'No matching machines'
            )}
          </div>
        ) : (
          filtered.map((option, filteredIndex) => {
            const index = filteredIndex + 1
            const isLocal = option.hostId === LOCAL_EXECUTION_HOST_ID
            const isWorkspace = option.hostId === machine.followHostId
            const isSelected = option.hostId === machine.pickedHostId
            const badge =
              isLocal && isWorkspace
                ? t('auto.components.status.bar.UsageMachineSwitcher.localActive', 'Local · Active')
                : isLocal
                  ? t('auto.components.status.bar.UsageMachineSwitcher.localBadge', 'Local')
                  : isWorkspace
                    ? t('auto.components.status.bar.UsageMachineSwitcher.activeBadge', 'Active')
                    : null

            return (
              <button
                key={option.hostId}
                id={`${listboxId}-opt-${index}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-machine-option={option.hostId}
                onMouseEnter={() => onFocusIndex(index)}
                onFocus={() => onFocusIndex(index)}
                onClick={() => handleSelect(option.hostId)}
                className={cn(
                  OPTION_CLS,
                  index === clampedIndex && 'bg-accent',
                  isSelected && 'font-medium',
                  option.unreachable && 'opacity-70'
                )}
              >
                <span className="flex min-w-0 flex-1 items-center gap-[7px] overflow-hidden">
                  <span className="inline-flex size-[13px] shrink-0 items-center justify-center text-muted-foreground">
                    {isLocal ? (
                      <Laptop className="size-[13px]" aria-hidden />
                    ) : (
                      <span
                        className={cn(
                          'size-1.5 rounded-full',
                          option.unreachable ? 'bg-destructive' : 'bg-status-success'
                        )}
                        aria-hidden
                      />
                    )}
                  </span>
                  <span className="min-w-0 truncate" title={option.label}>
                    {option.label}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  {option.unreachable ? (
                    <span className="shrink-0 text-[10.5px] font-normal text-destructive">
                      {t('auto.components.status.bar.UsageOptionsMenu.unreachable', 'Can’t reach')}
                    </span>
                  ) : null}
                  {badge ? (
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-[2.5px] text-[10px] font-medium leading-none',
                        isWorkspace
                          ? 'bg-foreground/10 text-foreground'
                          : 'bg-foreground/5 text-muted-foreground'
                      )}
                    >
                      {badge}
                    </span>
                  ) : null}
                  <span className="inline-flex size-[13px] shrink-0 items-center justify-center text-foreground">
                    {isSelected ? <Check className="size-[13px]" aria-hidden /> : null}
                  </span>
                </span>
              </button>
            )
          })
        )}
      </div>
    </PopoverContent>
  )
}
