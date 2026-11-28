import type React from 'react'
import { Fragment, useCallback, useRef, useState } from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator
} from '../../ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { filterSearchableSelectGroups } from './settings-form-option-filter'

export type SettingsSearchableSelectOption = {
  value: string
  label: string
  icon?: React.ReactNode
  /** Muted text after the label. */
  detail?: React.ReactNode
  keywords?: readonly string[]
  disabled?: boolean
  /** Language of the label when it differs from the UI's, e.g. a language's native name. */
  lang?: string
  action?: Omit<SettingsSearchableSelectAction, 'key'>
}

export type SettingsSearchableSelectGroup = {
  key: string
  heading?: string
  /** Draws a divider above this group when another group precedes it. */
  separated?: boolean
  /** A quiet link at the right of the heading, e.g. to browse more of this group online. */
  headingAction?: SettingsSearchableSelectHeadingAction
  options: readonly SettingsSearchableSelectOption[]
}

type SettingsSearchableSelectHeadingAction = {
  label: string
  /** Full name for assistive tech, e.g. where the link goes. */
  ariaLabel: string
  icon?: React.ReactNode
  onSelect: () => void
}

export type SettingsSearchableSelectAction = {
  key: string
  label: string
  icon?: React.ReactNode
  onSelect: () => void
}

type SettingsSearchableSelectProps = {
  ariaLabel: string
  value: string
  groups: readonly SettingsSearchableSelectGroup[]
  onValueChange: (value: string) => void
  searchPlaceholder: string
  compact?: boolean
  /** Size the trigger to its value like the plain settings selects, instead of a fixed 220px. */
  fitValue?: boolean
  emptyText?: string
  open?: boolean
  disabled?: boolean
  onOpenChange?: (open: boolean) => void
  query?: string
  onQueryChange?: (query: string) => void
  /** Reapplying a theme can clear its custom color overrides. */
  allowReselect?: boolean
  /** Non-selectable rows after the options, e.g. a loading indicator. */
  status?: React.ReactNode
  /** Footer rows that run a command instead of picking a value. */
  actions?: readonly SettingsSearchableSelectAction[]
  /** Footer actions become list items: arrow keys reach them and Enter runs one when nothing matches. */
  navigableActions?: boolean
}

// Why a prefix: footer commands share cmdk's value space with option values.
function actionCommandValue(key: string): string {
  return `settings-select-action:${key}`
}

/** A searchable settings dropdown that matches the New Worktree dialog pickers. */
export function SettingsSearchableSelect({
  ariaLabel,
  value,
  groups,
  onValueChange,
  searchPlaceholder,
  emptyText,
  compact = false,
  fitValue = false,
  open: controlledOpen,
  disabled = false,
  onOpenChange,
  query: controlledQuery,
  onQueryChange,
  allowReselect = false,
  status,
  actions,
  navigableActions = false
}: SettingsSearchableSelectProps): React.JSX.Element {
  const t = useTranslate()
  const [internalOpen, setOpen] = useState(false)
  const [internalQuery, setInternalQuery] = useState('')
  // Why reset in render, not remount on `disabled`: a remount drops focus from the trigger.
  const [wasDisabled, setWasDisabled] = useState(disabled)
  if (wasDisabled !== disabled) {
    setWasDisabled(disabled)
    if (disabled) {
      setOpen(false)
      setInternalQuery('')
    }
  }
  const open = controlledOpen ?? internalOpen
  const query = controlledQuery ?? internalQuery
  const setQuery = useCallback(
    (next: string) => {
      setInternalQuery(next)
      onQueryChange?.(next)
    },
    [onQueryChange]
  )
  const [commandSelection, setCommandSelection] = useState<{
    value: string
    selectedValue: string
    query: string
  }>(() => ({ value, selectedValue: value, query: '' }))
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const selected = groups.flatMap((group) => group.options).find((option) => option.value === value)
  const visibleGroups = open ? filterSearchableSelectGroups(groups, query) : []
  const enabledOptions = visibleGroups
    .flatMap((group) => group.options)
    .filter((option) => !option.disabled)
  const selectedValueChanged = commandSelection.selectedValue !== value
  const defaultCommandValue =
    (!query.trim() || selectedValueChanged
      ? enabledOptions.find((option) => option.value === value)?.value
      : undefined) ??
    enabledOptions[0]?.value ??
    (navigableActions && actions?.[0] ? actionCommandValue(actions[0].key) : '')
  const commandValue =
    commandSelection.query === query &&
    commandSelection.selectedValue === value &&
    (enabledOptions.some((option) => option.value === commandSelection.value) ||
      (navigableActions &&
        actions?.some((action) => actionCommandValue(action.key) === commandSelection.value)))
      ? commandSelection.value
      : defaultCommandValue

  const handleOpenChange = useCallback(
    (next: boolean) => {
      const nextOpen = next && !disabled
      setOpen(nextOpen)
      setQuery('')
      setCommandSelection({ value, selectedValue: value, query: '' })
      onOpenChange?.(nextOpen)
    },
    [disabled, onOpenChange, setQuery, value]
  )

  const close = (): void => handleOpenChange(false)

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (
      open ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      handleOpenChange(true)
    } else if (event.key.length === 1 && /\S/.test(event.key)) {
      event.preventDefault()
      handleOpenChange(true)
      setQuery(event.key)
    }
  }

  return (
    <Popover open={open && !disabled} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={compact ? 'ghost' : 'outline'}
          size="sm"
          role="combobox"
          aria-expanded={open && !disabled}
          aria-label={ariaLabel}
          disabled={disabled}
          onKeyDown={handleTriggerKeyDown}
          className={
            compact
              ? 'w-auto min-w-0 max-w-56 justify-between'
              : fitValue
                ? 'min-w-32 justify-between'
                : 'min-w-[220px] justify-between group-data-[compact]/settings-shell:min-w-[min(220px,100%)]'
          }
        >
          <span className="inline-flex min-w-0 flex-1 items-center gap-2">
            {selected?.icon}
            <span className="truncate">{selected?.label ?? value}</span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-(--radix-popover-content-available-height) w-[min(max(var(--radix-popover-trigger-width),18rem),var(--radix-popover-content-available-width))] flex-col"
        collisionPadding={8}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          requestAnimationFrame(() => {
            inputRef.current?.focus()
            // Why: long theme lists open scrolled to the current choice, like a native select.
            listRef.current
              ?.querySelector('[data-checked="true"]')
              ?.scrollIntoView({ block: 'nearest' })
          })
        }}
      >
        <Command
          shouldFilter={false}
          value={commandValue}
          onValueChange={(next) =>
            setCommandSelection({ value: next, selectedValue: value, query })
          }
          className="min-h-0 flex-1"
          label={searchPlaceholder}
        >
          <CommandInput
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            wrapperClassName="shrink-0"
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
          />
          <CommandList
            ref={listRef}
            className={navigableActions ? 'min-h-0 flex-1 scroll-pb-12' : 'min-h-0 flex-1'}
          >
            {visibleGroups.length === 0 && !status ? (
              <div className="py-6 text-center text-sm text-muted-foreground">
                {emptyText ??
                  t('auto.components.settings.SettingsSearchableSelect.noMatches', 'No matches.')}
              </div>
            ) : null}
            {visibleGroups.map((group, groupIndex) => (
              <Fragment key={group.key}>
                {group.separated && groupIndex > 0 ? <CommandSeparator /> : null}
                {/* Why beside, not inside, the heading: cmdk marks headings aria-hidden. */}
                <div className="relative">
                  {group.headingAction ? (
                    <button
                      type="button"
                      aria-label={group.headingAction.ariaLabel}
                      className="absolute top-1 right-2 z-10 flex h-7 items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      onClick={(event) => {
                        event.preventDefault()
                        close()
                        group.headingAction?.onSelect()
                      }}
                    >
                      {group.headingAction.label}
                      {group.headingAction.icon}
                    </button>
                  ) : null}
                  <CommandGroup heading={group.heading}>
                    {group.options.map((option) => (
                      <div key={option.value} className="flex items-center gap-1">
                        <CommandItem
                          value={option.value}
                          disabled={option.disabled}
                          data-checked={option.value === value}
                          className="min-w-0 flex-1"
                          onSelect={() => {
                            close()
                            if (allowReselect || option.value !== value) {
                              onValueChange(option.value)
                            }
                          }}
                        >
                          <Check
                            className={cn(
                              'size-4 shrink-0',
                              option.value === value ? 'opacity-100' : 'opacity-0'
                            )}
                          />
                          {option.icon}
                          <span lang={option.lang} className="min-w-0 truncate">
                            {option.label}
                          </span>
                          {option.detail ? (
                            <span className="ml-auto flex shrink-0 items-center text-xs text-muted-foreground">
                              {option.detail}
                            </span>
                          ) : null}
                        </CommandItem>
                        {option.action ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                className="mr-1 shrink-0"
                                aria-label={option.action.label}
                                disabled={option.disabled}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' || event.key === ' ') {
                                    event.stopPropagation()
                                  }
                                }}
                                onClick={() => {
                                  option.action?.onSelect()
                                  inputRef.current?.focus()
                                }}
                              >
                                {option.action.icon}
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent side="top" sideOffset={4}>
                              {option.action.label}
                            </TooltipContent>
                          </Tooltip>
                        ) : null}
                      </div>
                    ))}
                  </CommandGroup>
                </div>
              </Fragment>
            ))}
            {status}
            {navigableActions && actions && actions.length > 0 ? (
              // Why sticky inside the list: cmdk only navigates its list, and the footer stays pinned.
              <div className="sticky bottom-0 border-t border-border bg-popover">
                <CommandGroup>
                  {actions.map((action) => (
                    <CommandItem
                      key={action.key}
                      value={actionCommandValue(action.key)}
                      onSelect={() => {
                        close()
                        action.onSelect()
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                        <span className="flex size-4 shrink-0 items-center justify-center">
                          {action.icon}
                        </span>
                        <span className="min-w-0 truncate">{action.label}</span>
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </div>
            ) : null}
          </CommandList>
        </Command>
        {!navigableActions && actions && actions.length > 0 ? (
          <div className="shrink-0 border-t border-border">
            {actions.map((action) => (
              <Button
                key={action.key}
                type="button"
                variant="ghost"
                size="menu"
                className="w-full justify-start"
                onClick={() => {
                  close()
                  action.onSelect()
                }}
              >
                <span className="flex items-center gap-2 text-muted-foreground">
                  {action.icon}
                  {action.label}
                </span>
              </Button>
            ))}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
