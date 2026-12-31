// The group Items panel's scrollable list view: sticky header with search and removable filter chips,
// the merged items list, and loading/error/empty notes below.
import React from 'react'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotItemFilter } from '#shared/bots/bot-item-groups'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotItemsSearchResult } from '#shared/bots/items/bot-items-search'
import { botNeedsYouCount } from '#shared/bots/needs-you/bot-now'
import { BotGroupItemsFilteredEmpty } from './BotGroupItemsFilteredEmpty'
import { BotGroupPanelHeader } from './BotGroupPanelHeader'
import type { useBotGroupItems } from './use-bot-group-items'
import { BotItemsFilterButton } from '../items/list/BotItemsFilter'
import { renderBotGroupItemsAllClear } from '../items/list/BotItemsAllClear'
import { BotItemsList } from '../items/list/BotItemsList'
import { BotItemsLoading } from '../items/list/BotItemsLoading'
import { BotItemsReadFailed } from '../items/list/BotItemsReadFailed'
import {
  BotItemsSearchBar,
  BotItemsSearchButton,
  BotItemsSearchNoMatches,
  type BotItemsSearch
} from '../items/list/BotItemsSearch'
import type { BotNeedView } from '../needs-you/use-bot-now'
import { BotPanelStickyHeader } from '../panel/BotPanelStickyHeader'
import type { useRightSidebarGutterResize } from '@/components/right-sidebar/layout/right-sidebar-gutter-resize'

// Filter chips wrap as the sidebar narrows. Keep focused rows below the actual pinned band.
function trackHeaderHeight(list: HTMLFieldSetElement | null): (() => void) | undefined {
  const header = list?.parentElement?.querySelector<HTMLElement>('[data-bot-panel-sticky-header]')
  if (!list || !header) {
    return
  }
  const measure = (): void => {
    list.style.setProperty('--group-items-clearance', `${header.offsetHeight + 8}px`)
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(header)
  return () => observer.disconnect()
}

function BotGroupItemsNote({
  hasMembers,
  ready,
  failedRetry,
  rows,
  searching,
  searchQuery,
  searchMatchCount,
  onClearSearch,
  shownScope,
  shownBots,
  needsYouOnly,
  group,
  onClearFilters,
  onShowEverywhere
}: {
  hasMembers: boolean
  ready: boolean
  failedRetry: (() => void) | null
  rows: boolean
  searching: boolean
  searchQuery: string
  searchMatchCount: number
  onClearSearch: () => void
  shownScope: 'group' | 'all'
  shownBots: readonly Bot[]
  needsYouOnly: boolean
  group: BotGroup
  onClearFilters: () => void
  onShowEverywhere: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!hasMembers) {
    return null
  }
  if (failedRetry && !ready) {
    return <BotItemsReadFailed onRetry={failedRetry} />
  }
  if (!ready) {
    return rows ? null : <BotItemsLoading />
  }
  if (searching) {
    return searchMatchCount === 0 ? (
      <BotItemsSearchNoMatches query={searchQuery} onClear={onClearSearch} />
    ) : null
  }
  if (rows) {
    return null
  }
  if (shownScope === 'all' || shownBots.length > 0 || needsYouOnly) {
    return (
      <BotGroupItemsFilteredEmpty
        bots={shownBots}
        needsYou={needsYouOnly}
        groupName={shownScope === 'group' ? group.name : null}
        onClear={onClearFilters}
      />
    )
  }
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
      <ListChecks className="size-5" />
      <b className="text-[13px] font-medium text-foreground">
        {t('bots.groups.items.emptyTitle', 'No items from this group yet')}
      </b>
      <Button variant="outline" size="xs" onClick={onShowEverywhere}>
        {t('bots.groups.items.showEverywhere', 'Show everywhere')}
      </Button>
    </div>
  )
}

export function BotGroupItemsListView({
  group,
  members,
  merged,
  failedRetry,
  isHeld,
  offline,
  scope,
  shownScope,
  filter,
  shownFilter,
  filteredBots,
  shownBots,
  named,
  activeSearch,
  search,
  allClear,
  clock,
  walkKey,
  returnTo,
  scroll,
  gutterResize,
  placeOf,
  placed,
  needPlaceOf,
  onSetFilter,
  onSetScope,
  onRemoveBotFilter,
  onClearFilters,
  onOpenItem
}: {
  group: BotGroup
  members: readonly Bot[]
  merged: ReturnType<typeof useBotGroupItems>
  failedRetry: (() => void) | null
  isHeld: boolean
  offline: boolean
  scope: 'group' | 'all'
  shownScope: 'group' | 'all'
  filter: BotItemFilter
  shownFilter: BotItemFilter
  filteredBots: readonly Bot[]
  shownBots: readonly Bot[]
  named: string
  activeSearch: BotItemsSearchResult | null
  search: BotItemsSearch
  allClear: boolean
  clock: number
  walkKey: string
  returnTo: string | null
  scroll: React.RefObject<HTMLDivElement | null>
  gutterResize: ReturnType<typeof useRightSidebarGutterResize<HTMLDivElement>>
  placeOf: (item: BotItem) => string | null
  placed: ((item: BotItem) => boolean) | null
  needPlaceOf: ((need: BotNeedView) => string | null) | null
  onSetFilter: (next: BotItemFilter) => void
  onSetScope: (next: 'group' | 'all') => void
  onRemoveBotFilter: (memberKey: string) => void
  onClearFilters: () => void
  onOpenItem: (item: BotItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const canSearch = merged.shown.length > 0
  const searching = activeSearch !== null
  const asking = merged.needs.length + merged.stoppedForSignIn.length > 0
  const rows = merged.shown.length > 0 || asking
  const ready = merged.ready && (!isHeld || rows)

  return (
    <div
      data-bot-items-scroller=""
      tabIndex={-1}
      data-bot-home-panel=""
      // The wider left padding is the sidebar's resize grab area, 4 px clear of every row.
      // `relative`: the pinned header's sentinel sits at the scroller's top.
      className="@container scrollbar-sleek relative flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pl-3.5 pr-2 py-3 outline-none"
      onKeyDown={search.onPanelKeyDown}
      {...gutterResize}
    >
      <BotPanelStickyHeader>
        <BotGroupPanelHeader
          group={group}
          members={members}
          needsYou={merged.needsYou}
          working={merged.working}
          countedSessions={merged.countedSessions}
          next={merged.next}
          now={clock}
          onReturnToGroup={scope === 'all' ? () => onSetScope('group') : undefined}
          botFilters={filteredBots.map((bot) => ({
            bot,
            onRemove: () => onRemoveBotFilter(botRefKey(bot))
          }))}
          search={canSearch || search.open ? <BotItemsSearchButton search={search} /> : null}
          filter={
            members.length > 0 ? (
              <BotItemsFilterButton
                items={merged.shown}
                filter={filter}
                onFilter={onSetFilter}
                group={{
                  bots: members.map((bot) => ({
                    bot,
                    count: merged.openCounts.get(botRefKey(bot)) ?? 0
                  })),
                  scope: { value: scope, groupName: group.name, onChange: onSetScope },
                  needsYouCount: botNeedsYouCount(
                    merged.needs.length,
                    merged.list.groups.needs_you.length
                  ),
                  onClear: onClearFilters,
                  named: named || null
                }}
              />
            ) : null
          }
        />
        {search.open ? <BotItemsSearchBar search={search} /> : null}
      </BotPanelStickyHeader>
      <fieldset
        ref={trackHeaderHeight}
        disabled={offline}
        className="contents [&_*]:scroll-mt-[var(--group-items-clearance)]"
      >
        {/* A member's kept rows show while its refresh failed: say so above them, with Retry. */}
        {ready && failedRetry ? <BotItemsReadFailed stale onRetry={failedRetry} /> : null}
        <BotItemsList
          allClear={
            allClear
              ? renderBotGroupItemsAllClear(
                  members,
                  shownScope === 'group' ? group.name : undefined
                )
              : null
          }
          bot={{
            foldKey: walkKey,
            botOf: merged.botOf,
            seenOf: merged.seenOf,
            needBot: merged.needBot,
            placeOf,
            placed
          }}
          groups={activeSearch?.groups ?? merged.list.groups}
          listKey={`${walkKey}:${shownScope}`}
          rowKey={merged.rowKey}
          cancellationScope={JSON.stringify([
            scope,
            filter.botIds,
            filter.needsYou,
            isHeld,
            offline
          ])}
          seenEventId=""
          closedTotal={merged.list.closedTotal}
          onMoreClosed={isHeld || searching ? null : merged.list.loadMoreClosed}
          staleDays={null}
          now={clock}
          focusUid={returnTo}
          onOpen={onOpenItem}
          asks={{
            needs: merged.needs,
            stoppedForSignIn: merged.stoppedForSignIn,
            itemOf: merged.itemOf,
            placeOf: needPlaceOf,
            stoppedPlace:
              shownScope === 'all' ? t('bots.groups.items.sourceBotSettings', 'Bot settings') : null
          }}
          offline={offline}
          focusFallback={scroll}
          scroller={scroll}
          searchMatches={activeSearch?.matches ?? null}
          enterTargetUid={search.firstMatch ? merged.rowKey(search.firstMatch) : null}
          numberItems={merged.shown}
        />
        <BotGroupItemsNote
          hasMembers={members.length > 0}
          ready={ready}
          failedRetry={failedRetry}
          rows={rows}
          searching={searching}
          searchQuery={search.query}
          searchMatchCount={activeSearch?.matches.size ?? 0}
          onClearSearch={() => search.dismiss(true)}
          shownScope={shownScope}
          shownBots={shownBots}
          needsYouOnly={shownFilter.needsYou}
          group={group}
          onClearFilters={onClearFilters}
          onShowEverywhere={() => onSetScope('all')}
        />
      </fieldset>
    </div>
  )
}
