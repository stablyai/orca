// The inbox toolbar, after Slack's: a select checkbox with All / None / Read / Unread, Unreads toggle,
// source & status filter menu, and expandable inline search. With rows picked it becomes the bulk bar: Mark read, Mark unread, Clear.
import React, { useEffect, useRef, useState } from 'react'
import { MessageSquareDot, Search } from 'lucide-react'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ActivityInboxSourceFilter, ActivityInboxStatusFilter } from './activity-inbox-filters'
import { ActivityInboxBulkActions, type ActivityInboxBulkAction } from './ActivityInboxBulkActions'
import { ActivityInboxPickControl, type ActivityInboxPickPreset } from './ActivityInboxPickControl'
import { ActivityInboxSearchField } from './ActivityInboxSearchField'
import { ActivityInboxFilterMenu, useActivityInboxFilterSummary } from './ActivityInboxFilterMenu'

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

  // A named filter takes the room: Unreads goes icon-only, as in a narrow sidebar, so the active filter reads in full.
  const {
    sourceLabels,
    statusLabels,
    hasFilterMenu,
    activeFilterLabel,
    filterLabelShown,
    filterTriggerLabel
  } = useActivityInboxFilterSummary({
    sourceFilter,
    statusFilter,
    hasSourceFilterControl: onSourceFilterChange !== undefined,
    hasStatusFilterControl: onStatusFilterChange !== undefined
  })
  const unreadsLabel = t('activityInbox.unreads', 'Unreads')

  const handleSearchToggle = (nextOpen: boolean): void => {
    setSearchOpen(nextOpen)
    if (nextOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus())
    } else if (searchQuery.length > 0) {
      onSearchQueryChange?.('')
    }
  }
  const handleSearchEscape = (): void => {
    onSearchQueryChange?.('')
    setSearchOpen(false)
    searchToggleRef.current?.focus()
  }

  return (
    <div className="@container shrink-0 px-2 pt-0.5 pb-1.5">
      {/* A container so a narrow sidebar shortens the count and drops labels to icons instead of squeezing the row. */}
      <div className="flex h-6 min-w-0 items-center gap-1">
        <ActivityInboxPickControl
          selectRef={selectRef}
          pickedCount={pickedCount}
          pickableCount={pickableCount}
          readCount={readCount}
          onPickAll={onPickAll}
          onPickPreset={onPickPreset}
        />

        {pickedCount > 0 ? (
          <ActivityInboxBulkActions
            pickedCount={pickedCount}
            pickedHasRead={pickedHasRead}
            pickedHasUnread={pickedHasUnread}
            pickedHasClearable={pickedHasClearable}
            onBulk={runBulk}
          />
        ) : (
          <>
            <Tooltip>
              {/* Why a span: a trigger passed as the Toggle would overwrite its data-state="on" pressed styling. */}
              <TooltipTrigger asChild>
                <span className={cn('inline-flex', filterLabelShown ? 'shrink-0' : 'min-w-0')}>
                  <Toggle
                    ref={unreadsRef}
                    variant="chip-filter"
                    size="toolbar-compact"
                    className="shrink"
                    pressed={unreadsOnly}
                    onPressedChange={onUnreadsOnlyChange}
                  >
                    <MessageSquareDot className="size-3" />
                    <span
                      className={
                        filterLabelShown ? 'sr-only' : 'min-w-0 truncate @max-[232px]:sr-only'
                      }
                    >
                      {unreadsLabel}
                    </span>
                  </Toggle>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {unreadsLabel}
              </TooltipContent>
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
        <ActivityInboxSearchField
          inputRef={searchInputRef}
          query={searchQuery}
          onQueryChange={onSearchQueryChange}
          onEscape={handleSearchEscape}
        />
      ) : null}
      {/* Names the active filter where its button can't: in a narrow sidebar, and while the bulk bar replaces the button. */}
      {filterLabelShown ? (
        <div
          aria-hidden={pickedCount === 0}
          className={cn(
            'text-xs text-muted-foreground @max-[232px]:mt-1.5',
            pickedCount > 0 ? 'sr-only @max-[232px]:not-sr-only' : 'hidden @max-[232px]:block'
          )}
        >
          {filterTriggerLabel}
        </div>
      ) : null}
    </div>
  )
}
