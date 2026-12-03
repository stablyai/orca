// The inbox toolbar, after Slack's: a select checkbox with All / None / Read / Unread, Unreads toggle,
// status filter menu, and expandable inline search. With rows picked it becomes the bulk bar: Mark read, Mark unread, Clear.
import React, { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  CircleDot,
  ListFilter,
  MessageSquareDot,
  Search,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxStatusFilter } from './activity-inbox-filters'

export type ActivityInboxBulkAction = 'read' | 'unread' | 'clear'
export type ActivityInboxPickPreset = 'all' | 'none' | 'read' | 'unread'

export function ActivityInboxToolbar({
  pickedCount,
  pickableCount,
  readCount,
  pickedHasRead,
  pickedHasUnread,
  pickedHasClearable,
  unreadsOnly,
  onUnreadsOnlyChange,
  statusFilter = 'all',
  onStatusFilterChange,
  searchQuery = '',
  onSearchQueryChange,
  onPickAll,
  onPickPreset,
  onBulk
}: {
  pickedCount: number
  pickableCount: number
  /** Read rows among the pickable ones, for the menu's counts. */
  readCount: number
  pickedHasRead: boolean
  pickedHasUnread: boolean
  pickedHasClearable: boolean
  unreadsOnly: boolean
  onUnreadsOnlyChange: (on: boolean) => void
  statusFilter?: ActivityInboxStatusFilter
  onStatusFilterChange?: (filter: ActivityInboxStatusFilter) => void
  searchQuery?: string
  onSearchQueryChange?: (query: string) => void
  /** The checkbox: picks every pickable row, or none once all are picked. */
  onPickAll: () => void
  onPickPreset: (preset: ActivityInboxPickPreset) => void
  onBulk: (action: ActivityInboxBulkAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [searchOpen, setSearchOpen] = useState(false)
  const isSearchVisible = searchOpen || searchQuery.length > 0
  const checked =
    pickedCount === 0 ? false : pickedCount >= pickableCount ? true : ('indeterminate' as const)
  const selectLabel = t('activityInbox.selectRows', 'Select rows')
  const selectRef = useRef<HTMLButtonElement>(null)
  const unreadsRef = useRef<HTMLButtonElement>(null)
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const refocusRef = useRef(false)
  // A bulk action ends picking and unmounts the bar's buttons. Once that renders, focus the checkbox, or the
  // Unreads toggle when clearing left nothing to pick and the checkbox is disabled.
  const runBulk = (action: ActivityInboxBulkAction): void => {
    refocusRef.current = true
    onBulk(action)
  }
  useEffect(() => {
    if (!refocusRef.current) {
      return
    }
    refocusRef.current = false
    const select = selectRef.current
    ;(select && !select.disabled ? select : unreadsRef.current)?.focus()
  })

  const statusLabels: Record<ActivityInboxStatusFilter, string> = {
    all: t('activityInbox.statusAll', 'All'),
    attention: t('activityInbox.statusAttention', 'Needs you'),
    done: t('activityInbox.statusDone', 'Done'),
    failed: t('activityInbox.statusFailed', 'Failed')
  }

  const handleSearchToggle = (nextOpen: boolean): void => {
    setSearchOpen(nextOpen)
    if (nextOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus())
    } else if (searchQuery.length > 0) {
      onSearchQueryChange?.('')
    }
  }

  return (
    <div className="shrink-0 border-b border-border/60 px-2 pt-0.5 pb-2">
      <div className="flex h-7 items-center gap-1.5">
        <ButtonGroup className="h-7 shrink-0">
          <span className="inline-flex h-full items-center rounded-md border border-border bg-background px-2 shadow-xs dark:border-input dark:bg-input/30">
            <Checkbox
              ref={selectRef}
              checked={checked}
              disabled={pickableCount === 0}
              aria-label={selectLabel}
              onClick={(event) => {
                event.preventDefault()
                onPickAll()
              }}
            />
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-toolbar"
                className="w-5.5"
                aria-label={t('activityInbox.selectMenu', 'Select by')}
              >
                <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-40">
              <PresetItem
                label={t('activityInbox.pickAll', 'All')}
                count={pickableCount}
                onSelect={() => onPickPreset('all')}
              />
              <PresetItem
                label={t('activityInbox.pickNone', 'None')}
                disabled={pickedCount === 0}
                onSelect={() => onPickPreset('none')}
              />
              <DropdownMenuSeparator />
              <PresetItem
                label={t('activityInbox.pickRead', 'Read')}
                count={readCount}
                onSelect={() => onPickPreset('read')}
              />
              <PresetItem
                label={t('activityInbox.pickUnread', 'Unread')}
                count={pickableCount - readCount}
                onSelect={() => onPickPreset('unread')}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>

        {pickedCount > 0 ? (
          <>
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {t('activityInbox.pickedCount', '{{count}} selected', { count: pickedCount })}
            </span>
            <BulkIconButton
              label={t('activityInbox.markRead', 'Mark as read')}
              disabled={!pickedHasUnread}
              onClick={() => runBulk('read')}
            >
              <Check className="size-3.5" />
            </BulkIconButton>
            <BulkIconButton
              label={t('activityInbox.markUnread', 'Mark as unread')}
              disabled={!pickedHasRead}
              onClick={() => runBulk('unread')}
            >
              <CircleDot className="size-3.5" />
            </BulkIconButton>
            <Button
              type="button"
              variant="outline"
              size="toolbar"
              disabled={!pickedHasClearable}
              onClick={() => runBulk('clear')}
            >
              <X className="size-3.5" />
              {t('activityInbox.clear', 'Clear')}
            </Button>
          </>
        ) : (
          <>
            <Toggle
              ref={unreadsRef}
              variant="chip-filter"
              size="toolbar"
              pressed={unreadsOnly}
              onPressedChange={onUnreadsOnlyChange}
            >
              <MessageSquareDot className="size-3.5" />
              {t('activityInbox.unreads', 'Unreads')}
            </Toggle>

            {onStatusFilterChange ? (
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant={statusFilter === 'all' ? 'outline' : 'default'}
                        size="toolbar"
                        aria-label={
                          statusFilter === 'all'
                            ? t('activityInbox.filterByStatus', 'Filter by status')
                            : t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
                                status: statusLabels[statusFilter]
                              })
                        }
                      >
                        <ListFilter className="size-3.5" />
                        <ChevronDown className="size-3" />
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {statusFilter === 'all'
                      ? t('activityInbox.filterByStatus', 'Filter by status')
                      : t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
                          status: statusLabels[statusFilter]
                        })}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start" className="min-w-40">
                  <StatusFilterItem
                    label={t('activityInbox.statusAllFull', 'All statuses')}
                    active={statusFilter === 'all'}
                    onSelect={() => onStatusFilterChange('all')}
                  />
                  <StatusFilterItem
                    label={statusLabels.attention}
                    active={statusFilter === 'attention'}
                    onSelect={() => onStatusFilterChange('attention')}
                  />
                  <StatusFilterItem
                    label={statusLabels.done}
                    active={statusFilter === 'done'}
                    onSelect={() => onStatusFilterChange('done')}
                  />
                  <StatusFilterItem
                    label={statusLabels.failed}
                    active={statusFilter === 'failed'}
                    onSelect={() => onStatusFilterChange('failed')}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            {onSearchQueryChange ? (
              <div className="ml-auto">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Toggle
                      ref={searchToggleRef}
                      variant="chip-filter"
                      size="icon-toolbar"
                      pressed={isSearchVisible}
                      aria-label={t('activityInbox.search', 'Search activity')}
                      onPressedChange={handleSearchToggle}
                    >
                      <Search className="size-3.5" />
                    </Toggle>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {t('activityInbox.search', 'Search activity')}
                  </TooltipContent>
                </Tooltip>
              </div>
            ) : null}
          </>
        )}
      </div>

      {onSearchQueryChange && isSearchVisible && pickedCount === 0 ? (
        <div className="relative mt-2">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            ref={searchInputRef}
            type="text"
            density="compact"
            surface="background"
            inset="leadingIcon"
            adornment={searchQuery.length > 0 ? 'trailing' : 'none'}
            focusFeedback="border"
            value={searchQuery}
            placeholder={t('activityInbox.searchPlaceholder', 'Filter activity…')}
            aria-label={t('activityInbox.search', 'Search activity')}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onSearchQueryChange('')
                setSearchOpen(false)
                searchToggleRef.current?.focus()
              }
            }}
          />
          {searchQuery.length > 0 ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              className="absolute top-1/2 right-0.5 -translate-y-1/2"
              aria-label={t('activityInbox.clearSearch', 'Clear search')}
              onClick={() => {
                onSearchQueryChange('')
                searchInputRef.current?.focus()
              }}
            >
              <X className="size-3" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function PresetItem({
  label,
  count,
  disabled,
  onSelect
}: {
  label: string
  count?: number
  disabled?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem disabled={disabled ?? count === 0} onSelect={onSelect}>
      {label}
      {count === undefined ? null : (
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>
      )}
    </DropdownMenuItem>
  )
}

function StatusFilterItem({
  label,
  active,
  onSelect
}: {
  label: string
  active: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <span>{label}</span>
      {active ? <Check className="ml-auto size-3.5 text-foreground" aria-hidden /> : null}
    </DropdownMenuItem>
  )
}

function BulkIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why a span: a disabled button fires no pointer events, so its tooltip would never show. */}
        <span className="inline-flex">
          <Button
            type="button"
            variant="outline"
            size="icon-toolbar"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
