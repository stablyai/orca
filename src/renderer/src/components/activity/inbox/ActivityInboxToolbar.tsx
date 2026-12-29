// The inbox toolbar, after Slack's: a select checkbox with All / None / Read / Unread, Unreads toggle,
// status filter menu, and expandable inline search. With rows picked it becomes the bulk bar: Mark read, Mark unread, Clear.
import React, { useEffect, useRef, useState } from 'react'
import { MessageSquareDot, Search } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ActivityInboxStatusFilter } from './activity-inbox-filters'
import type { ActivityInboxGroupBy } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { ActivityInboxGroupByMenu } from './ActivityInboxGroupByMenu'
import { ActivityInboxSourceMenu } from './ActivityInboxSourceMenu'
import type { ActivitySourceFilter } from './use-activity-source-filter'
import { ActivityInboxBulkActions, type ActivityInboxBulkAction } from './ActivityInboxBulkActions'
import { ActivityInboxPickControl, type ActivityInboxPickPreset } from './ActivityInboxPickControl'
import { ActivityInboxSearchField } from './ActivityInboxSearchField'
import { ActivityInboxStatusFilterMenu } from './ActivityInboxStatusFilterMenu'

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
  sourceFilter,
  groupBy,
  onGroupByChange,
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
  onUnreadsOnlyChange?: (on: boolean) => void
  statusFilter?: ActivityInboxStatusFilter
  onStatusFilterChange?: (filter: ActivityInboxStatusFilter) => void
  sourceFilter?: ActivitySourceFilter
  groupBy?: ActivityInboxGroupBy
  onGroupByChange?: (groupBy: ActivityInboxGroupBy) => void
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
    ;(select && !select.disabled
      ? select
      : (unreadsRef.current ?? searchToggleRef.current)
    )?.focus()
  })

  const statusLabels: Record<ActivityInboxStatusFilter, string> = {
    all: t('activityInbox.statusAll', 'All'),
    attention: t('activityInbox.statusAttention', 'Needs you'),
    done: t('activityInbox.statusDone', 'Done'),
    failed: t('activityInbox.statusFailed', 'Failed')
  }

  // A named status filter takes the room: Unreads goes icon-only, as in a narrow sidebar, so the status reads in full.
  const statusLabelShown = onStatusFilterChange !== undefined && statusFilter !== 'all'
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
          readPresets={onUnreadsOnlyChange !== undefined}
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
            {onUnreadsOnlyChange ? (
              <Tooltip>
                {/* Why a span: a trigger passed as the Toggle would overwrite its data-state="on" pressed styling. */}
                <TooltipTrigger asChild>
                  <span className={cn('inline-flex', statusLabelShown ? 'shrink-0' : 'min-w-0')}>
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
                          statusLabelShown ? 'sr-only' : 'min-w-0 truncate @max-[300px]:sr-only'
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
            ) : null}

            {onStatusFilterChange ? (
              <ActivityInboxStatusFilterMenu
                statusFilter={statusFilter}
                statusLabels={statusLabels}
                onChange={onStatusFilterChange}
              />
            ) : null}

            {sourceFilter ? <ActivityInboxSourceMenu filter={sourceFilter} /> : null}
            {groupBy && onGroupByChange ? (
              <ActivityInboxGroupByMenu groupBy={groupBy} onChange={onGroupByChange} />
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

      <Collapse open={Boolean(onSearchQueryChange && isSearchVisible && pickedCount === 0)}>
        {onSearchQueryChange ? (
          <ActivityInboxSearchField
            inputRef={searchInputRef}
            query={searchQuery}
            onQueryChange={onSearchQueryChange}
            onEscape={handleSearchEscape}
          />
        ) : null}
      </Collapse>
      {/* Names the status where its button can't: in a narrow sidebar, and while the bulk bar replaces the button. */}
      <Collapse open={statusLabelShown}>
        <div
          aria-hidden={pickedCount === 0}
          className={cn(
            'text-xs text-muted-foreground @max-[300px]:mt-1.5',
            pickedCount > 0 ? 'sr-only @max-[300px]:not-sr-only' : 'hidden @max-[300px]:block'
          )}
        >
          {t('activityInbox.filterByStatusActive', 'Filter: {{status}}', {
            status: statusLabels[statusFilter]
          })}
        </div>
      </Collapse>
    </div>
  )
}
