// The inbox toolbar, after Slack's: a select checkbox with All / None / Read / Unread, Unreads toggle,
// source & status filter menu, and expandable inline search. With rows picked it becomes the bulk bar: Mark read, Mark unread, Clear.
import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, MessageSquareDot, Search, X } from 'lucide-react'
import { MarkUnreadIcon } from '@/components/icons/MarkUnreadIcon'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxSourceFilter, ActivityInboxStatusFilter } from './activity-inbox-filters'
import { ActivityInboxFilterMenu, BulkIconButton, PresetItem } from './ActivityInboxToolbarParts'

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
  sourceFilter = 'all',
  onSourceFilterChange,
  statusFilter = 'all',
  onStatusFilterChange,
  filterTriggerRef,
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
  sourceFilter?: ActivityInboxSourceFilter
  onSourceFilterChange?: (filter: ActivityInboxSourceFilter) => void
  statusFilter?: ActivityInboxStatusFilter
  onStatusFilterChange?: (filter: ActivityInboxStatusFilter) => void
  filterTriggerRef?: React.Ref<HTMLButtonElement>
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

  const sourceLabels: Record<ActivityInboxSourceFilter, string> = {
    all: t('activityInbox.sourceAll', 'All'),
    bots: t('activityInbox.sourceBots', 'Bots'),
    agents: t('activityInbox.sourceAgents', 'Agents')
  }

  const statusLabels: Record<ActivityInboxStatusFilter, string> = {
    all: t('activityInbox.statusAll', 'All'),
    attention: t('activityInbox.statusAttention', 'Needs you'),
    done: t('activityInbox.statusDone', 'Done'),
    failed: t('activityInbox.statusFailed', 'Failed')
  }

  const hasFilterMenu = onSourceFilterChange !== undefined || onStatusFilterChange !== undefined
  const hasSourceFilter = onSourceFilterChange !== undefined && sourceFilter !== 'all'
  const hasStatusFilter = onStatusFilterChange !== undefined && statusFilter !== 'all'
  const activeFilterParts = [
    ...(hasSourceFilter ? [sourceLabels[sourceFilter]] : []),
    ...(hasStatusFilter ? [statusLabels[statusFilter]] : [])
  ]
  const activeFilterLabel = activeFilterParts.join(' · ')
  // A named filter takes the room: Unreads goes icon-only, as in a narrow sidebar, so the active filter reads in full.
  const filterLabelShown = activeFilterParts.length > 0
  const filterTriggerLabel = filterLabelShown
    ? onSourceFilterChange
      ? t('activityInbox.filterActive', 'Filter: {{filter}}', {
          filter: activeFilterLabel
        })
      : t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
          status: statusLabels[statusFilter]
        })
    : onSourceFilterChange
      ? t('activityInbox.filterActivity', 'Filter activity')
      : t('activityInbox.filterByStatus', 'Filter by status')
  const unreadsLabel = t('activityInbox.unreads', 'Unreads')

  const handleSearchToggle = (nextOpen: boolean): void => {
    setSearchOpen(nextOpen)
    if (nextOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus())
    } else if (searchQuery.length > 0) {
      onSearchQueryChange?.('')
    }
  }

  return (
    <div className="shrink-0 px-2 pt-0.5 pb-1.5">
      {/* A container so a narrow sidebar drops the Unreads and Clear labels to icons instead of squeezing the row. */}
      <div className="@container flex h-6 min-w-0 items-center gap-1">
        <ButtonGroup className="h-6 shrink-0">
          <span className="inline-flex h-full items-center rounded-md border border-border bg-background px-1.5 shadow-xs dark:border-input dark:bg-input/30">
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
                size="icon-xs"
                className="w-5"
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
              <Check className="size-3" />
            </BulkIconButton>
            <BulkIconButton
              label={t('activityInbox.markUnread', 'Mark as unread')}
              disabled={!pickedHasRead}
              onClick={() => runBulk('unread')}
            >
              <MarkUnreadIcon className="size-3" />
            </BulkIconButton>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!pickedHasClearable}
              onClick={() => runBulk('clear')}
            >
              <X className="size-3" />
              <span className="@max-[232px]:sr-only">{t('activityInbox.clear', 'Clear')}</span>
            </Button>
          </>
        ) : (
          <>
            <Tooltip>
              {/* Why a span: a trigger passed as the Toggle would overwrite its data-state="on" pressed styling. */}
              <TooltipTrigger asChild>
                <span className="inline-flex shrink-0">
                  <Toggle
                    ref={unreadsRef}
                    variant="chip-filter"
                    size="toolbar-compact"
                    pressed={unreadsOnly}
                    onPressedChange={onUnreadsOnlyChange}
                  >
                    <MessageSquareDot className="size-3" />
                    <span className={filterLabelShown ? 'sr-only' : '@max-[232px]:sr-only'}>
                      {unreadsLabel}
                    </span>
                  </Toggle>
                </span>
              </TooltipTrigger>
              {filterLabelShown ? (
                <TooltipContent side="top" sideOffset={4}>
                  {unreadsLabel}
                </TooltipContent>
              ) : null}
            </Tooltip>

            {hasFilterMenu ? (
              <ActivityInboxFilterMenu
                sourceFilter={sourceFilter}
                onSourceFilterChange={onSourceFilterChange}
                statusFilter={statusFilter}
                onStatusFilterChange={onStatusFilterChange}
                sourceLabels={sourceLabels}
                statusLabels={statusLabels}
                activeFilterLabel={activeFilterLabel}
                filterTriggerLabel={filterTriggerLabel}
                filterLabelShown={filterLabelShown}
                triggerRef={filterTriggerRef}
              />
            ) : null}

            {onSearchQueryChange ? (
              <div className="ml-auto shrink-0">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Toggle
                      ref={searchToggleRef}
                      variant="chip-filter"
                      size="icon-toolbar-compact"
                      pressed={isSearchVisible}
                      aria-label={t('activityInbox.search', 'Search activity')}
                      onPressedChange={handleSearchToggle}
                    >
                      <Search className="size-3" />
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
        <div className="relative mt-1.5">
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
