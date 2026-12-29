// Unreads shows unread news and to-dos, plus the row you opened: until you open another, or it left Needs you.
import { useLatestHandler } from '@/lib/use-latest-handler'
import { recomputeOn } from '@/lib/recompute-on'
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { readBotItemsSeenVersion, subscribeBotItemsSeen } from '@/lib/bot-items-seen'
import { VIRTUALIZED_LIST_MIN_ROWS, VirtualizedList } from '@/components/ui/virtualized-list'
import { getFocusedAgentPaneKeyForWorktree } from '@/components/sidebar/workspace-card/activity/focused-agent-row-highlight'
import type { ThreadReadFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { useAllAgentPaneThreads } from '../threads/use-agent-pane-threads'
import { useActivityThreadActionBindings } from '../thread-list/use-activity-thread-action-bindings'
import type { Bot } from '../../../../../shared/bot-types'
import { keptItemLeft } from './activity-inbox-opened'
import { useActivityInboxOpenedEntry } from './use-activity-inbox-opened-entry'
import { agentEntriesOf, type AgentEntryCache } from './activity-inbox-agent-entries'
import { ActivityInboxBotItemsReader, useActivityInboxBotSources } from './ActivityInboxBotRows'
import { ActivityInboxEntryRow, type ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxGroupHeadingRow } from './ActivityInboxGroupHeadingRow'
import { useActivityInboxGroups, type ActivityInboxListRow } from './use-activity-inbox-groups'
import { ActivityInboxNoRows } from './ActivityInboxNoRows'
import { ActivityInboxHeaderCount } from './ActivityInboxHeaderCount'
import { ActivityInboxMarkAllRead } from './ActivityInboxMarkAllRead'
import { ActivityInboxToolbar } from './ActivityInboxToolbar'
import { ActivityInboxSourceChips } from './ActivityInboxSourceChips'
import { useActivityMarkReadRows } from './use-activity-mark-read-rows'
import { useActivitySourceFilter } from './use-activity-source-filter'
import {
  effectiveStatusFilter,
  filterActivityInboxEntries,
  matchesActivityInboxView
} from './activity-inbox-filters'
import { ActivityInboxRowHandlersContext } from './ActivityInboxRowControls'
import { useActivityInboxActions } from './use-activity-inbox-actions'
import {
  advanceBotItemCursors,
  buildBotItemEntries,
  pruneBotItemMarks
} from './activity-inbox-bot-item-reads'
import { holdActivityInboxOpen } from './activity-inbox-open'
import { hasReadState, isActivityInboxEntryPickable } from './activity-inbox-entry-state'
import {
  createActivityInboxSelection,
  useActivityInboxPickedKeys
} from './activity-inbox-selection'
import { useActivityInboxKeyboard } from './use-activity-inbox-keyboard'
import { buildMessageEntries, type MessageEntryCache } from './activity-inbox-message-entries'
import { useOwnerMessages } from '@/lib/owner-messages/owner-messages'
import { useActivityInboxView } from './use-activity-inbox-view'
import { ActivityInboxViewHeader } from './ActivityInboxViewHeader'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { orderActivityInboxEntries } from './activity-inbox-order'
import { appStoreActions } from '@/store/actions'

type OpenItem = { key: string; worktreeId: string | null; windowed: boolean }

const NO_BOTS: readonly Bot[] = []
// Title, two body lines and the context line; rows measure themselves once mounted.
const ROW_HEIGHT_ESTIMATE_PX = 96
const GROUP_HEADING_HEIGHT_ESTIMATE_PX = 32
const getActivityInboxRowKey = (row: ActivityInboxListRow): string => row.key
const estimateActivityInboxRowHeight = (row: ActivityInboxListRow): number =>
  row.kind === 'group' ? GROUP_HEADING_HEIGHT_ESTIMATE_PX : ROW_HEIGHT_ESTIMATE_PX

/**
 * Agents waiting on you, bots' items in Needs you, access requests, and finished turns, in one list, newest
 * first. A bot's own chats and workspaces show as that bot; dispatched child workers never show.
 */
export default function ActivityInbox({
  actionsTarget,
  countTarget,
  readFilter,
  setReadFilter
}: {
  actionsTarget?: HTMLElement | null
  countTarget?: HTMLElement | null
  readFilter: ThreadReadFilter
  setReadFilter: (filter: ThreadReadFilter) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { storeData, allThreads } = useAllAgentPaneThreads({ inbox: true })
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const botsEnabled = useAppStore(selectBotsEnabled)
  const bots = botsEnabled ? allBots : NO_BOTS
  const sources = useActivityInboxBotSources()
  const seenVersion = useSyncExternalStore(subscribeBotItemsSeen, readBotItemsSeenVersion)
  const itemMarks = useAppStoreKey('botItemActivityMarks')
  const [opened, setOpened] = useState<ActivityInboxEntry | null>(null)
  const [popoverItem, setPopoverItem] = useState<OpenItem | null>(null)
  const openedKey = opened?.key ?? null
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  // Clear popover state when navigating to a different workspace so switching back never reopens a stale popover.
  if (popoverItem && popoverItem.worktreeId !== activeWorktreeId) {
    setPopoverItem(null)
  }
  // Bots were switched off: a kept question must not open again.
  if (!botsEnabled && opened?.kind === 'item') {
    setOpened(null)
    setPopoverItem(null)
  }
  const popoverItemKey =
    popoverItem && popoverItem.worktreeId === activeWorktreeId ? popoverItem.key : null
  const focusedPaneKey = useAppStore((s) =>
    s.activeView === 'terminal' && s.activeWorktreeId
      ? getFocusedAgentPaneKeyForWorktree(s, s.activeWorktreeId)
      : null
  )
  const [itemsByBot, onItems] = useBotItemsByBot()
  const ownerMessages = useOwnerMessages()
  // The rail's mark pruner stands down while this one prunes.
  useEffect(holdActivityInboxOpen, [])

  // Which bot a workspace belongs to reads its nesting and its host's status: recompute when either changes.
  const lineage = useAppStoreWithHostStatuses((s, statuses) =>
    selectSidebarLineageParentIdentities(s, statuses)
  )
  const folders = useAppStore(selectFolderWorkspaces)
  const worktreeRows = useAppStore(selectWorktreesByRepo)
  const detectedRows = useAppStore(selectDetectedWorktreesByRepo)
  // One status change rebuilds one entry: unchanged threads keep their object, and so their cached entry.
  const agentEntryCache = useMemo<AgentEntryCache>(
    () => recomputeOn([bots, lineage, folders, worktreeRows, detectedRows], () => new WeakMap()),
    [bots, lineage, folders, worktreeRows, detectedRows]
  )
  const { entries: agentEntries, hiddenUnread } = useMemo(
    () => agentEntriesOf(allThreads, bots, agentEntryCache),
    [allThreads, bots, agentEntryCache]
  )
  const messageEntryCache = useMemo<MessageEntryCache>(
    () => recomputeOn([agentEntryCache], () => new WeakMap()),
    [agentEntryCache]
  )
  const messageEntries = useMemo(
    () => buildMessageEntries(ownerMessages, allThreads, bots, messageEntryCache),
    [ownerMessages, allThreads, bots, messageEntryCache]
  )
  // Item rows only for bots the dot counts (live, unpaused, with items needing you).
  const countedBotsByKey = useMemo(
    () => new Map(sources.bots.map(({ bot }) => [botRefKey(bot), bot])),
    [sources.bots]
  )
  const listedEntries = useMemo(
    () =>
      recomputeOn([seenVersion], () => {
        const all: ActivityInboxEntry[] = [
          ...agentEntries,
          ...messageEntries,
          ...buildBotItemEntries(itemsByBot, countedBotsByKey, itemMarks, openedKey)
        ]
        // A request is a to-do: listed until it is decided or expires, opened or not.
        for (const request of sources.requests) {
          all.push({
            kind: 'access',
            key: `access:${request.hostId}:${request.requestId}`,
            at: request.createdAt,
            request,
            bot:
              bots.find((bot) => bot.id === request.botId && bot.hostId === request.hostId) ?? null
          })
        }
        return all
      }),
    [
      agentEntries,
      messageEntries,
      itemsByBot,
      countedBotsByKey,
      itemMarks,
      seenVersion,
      sources.requests,
      bots,
      openedKey
    ]
  )
  const { entries, openedItemLeft } = useActivityInboxOpenedEntry({
    listedEntries,
    opened,
    setOpened,
    popoverItemKey,
    countedBotsByKey,
    itemsByBot,
    allThreads,
    bots
  })

  // Keep the host cursor and the marks in step with what the bots' lists hold now.
  useEffect(() => {
    // allBots: deleting an uncounted bot leaves the counted set unchanged.
    recomputeOn([seenVersion, allBots], () => {
      advanceBotItemCursors(itemsByBot, countedBotsByKey.values(), itemMarks)
      pruneBotItemMarks(itemsByBot, countedBotsByKey, itemMarks, botsEnabled)
    })
  }, [itemsByBot, countedBotsByKey, itemMarks, seenVersion, botsEnabled, allBots])

  const unreadsOnly = readFilter === 'unread'
  // Kept in the store, like Unreads: the inbox unmounts whenever Activity closes, and reopening it keeps the filter.
  const statusFilter = useAppStoreKey('activityInboxStatusFilter')
  const setStatusFilter = appStoreActions.setActivityInboxStatusFilter
  const {
    view,
    messagesOnly,
    messageReadFailures,
    messagesUnknown,
    messagesOmitted,
    messagesPending
  } = useActivityInboxView()
  const [searchQuery, setSearchQuery] = useState('')
  const setUnreadsOnly = useCallback(
    (on: boolean) => setReadFilter(on ? 'unread' : 'all'),
    [setReadFilter]
  )
  const orderedEntries = useMemo(() => orderActivityInboxEntries(entries), [entries])
  // Unreads is a filter too: clearing leaves nothing hiding rows.
  const clearFilters = useCallback(() => {
    if (!messagesOnly) {
      setStatusFilter('all')
    }
    setSearchQuery('')
    setUnreadsOnly(false)
  }, [messagesOnly, setStatusFilter, setUnreadsOnly])
  const filteredEntries = useMemo(
    () =>
      filterActivityInboxEntries(orderedEntries, {
        unreadsOnly,
        openedKey,
        view,
        statusFilter,
        searchQuery
      }),
    [orderedEntries, unreadsOnly, openedKey, view, statusFilter, searchQuery]
  )
  const sourceFilter = useActivitySourceFilter(filteredEntries, bots)
  const shownEntries = sourceFilter.shown
  const groupBy = useAppStoreKey('activityInboxGroupBy')
  const {
    rows: listRows,
    openEntries,
    toggle: toggleGroup
  } = useActivityInboxGroups(shownEntries, groupBy, sourceFilter)

  // Crossing back to natural flow remounts the open reply and rereads it from the host.
  const windowed = listRows.length >= VIRTUALIZED_LIST_MIN_ROWS
  if (unreadsOnly && popoverItem && !popoverItem.windowed && windowed) {
    setPopoverItem((current) => current && { ...current, windowed })
  }

  const [selection] = useState(createActivityInboxSelection)
  const pickableEntries = useMemo(
    () => openEntries.filter(isActivityInboxEntryPickable),
    [openEntries]
  )
  useLayoutEffect(() => {
    selection.setPickable(pickableEntries.map((entry) => entry.key))
  }, [selection, pickableEntries])
  const pickedKeys = useActivityInboxPickedKeys(selection)

  const { agentThreads, markAllReadThreads, unreadItemRows } = useActivityMarkReadRows(
    agentEntries,
    hiddenUnread,
    entries,
    sourceFilter.apply
  )
  const threadActions = useActivityThreadActionBindings({
    visibleThreads: agentThreads,
    markAllReadThreads,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  // To-dos (access requests, an older host's items) are left alone by Mark all read, so they never keep it enabled.
  const hasUnread = threadActions.hasUnreadThreads || unreadItemRows.length > 0

  const actions = useActivityInboxActions({
    shownEntries: openEntries,
    itemsByBot,
    unreadItemRows,
    threadActions,
    selection,
    unreadsOnly,
    openedKey,
    openedItemLeft,
    setOpened,
    setPopoverItem
  })

  // A bot item or access request you opened stays selected until you open another row, wherever focus goes
  // next (opening one focuses the bot's chat). Otherwise an agent row follows the pane you have focused; until
  // a focus lands, the agent row you opened keeps the highlight.
  const focusedKey = focusedPaneKey === null ? null : `agent:${focusedPaneKey}`
  const selectedKey =
    opened && opened.kind !== 'agent' ? opened.key : (focusedKey ?? opened?.key ?? null)

  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const attachScrollElement = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element
    setScrollElement(element)
  }, [])
  const listRef = useRef<HTMLDivElement | null>(null)
  const orderedKeys = useMemo(() => openEntries.map((entry) => entry.key), [openEntries])
  const keyboard = useActivityInboxKeyboard({
    listRef,
    fallbackFocusRef: scrollRef,
    orderedKeys,
    openedKey,
    unreadsOnly,
    openEntry: actions.openEntry,
    onToggleRead: actions.toggleReadByKey,
    onClear: actions.clearByKey,
    onPick: actions.pickByKey,
    onDropPicks: actions.dropPicks,
    onMarkAllRead: actions.markAllRead
  })

  // A bot whose items are still being read may hold the only rows: say nothing rather than "all caught up".
  const itemsPending = sources.bots.some(({ bot }) => !itemsByBot.get(botRefKey(bot))?.items)
  const listPending = (itemsPending && !messagesOnly) || messagesPending
  const hasRows = entries.some((entry) => matchesActivityInboxView(entry, view))
  const headerActions = actionsTarget
    ? createPortal(
        <ActivityInboxMarkAllRead disabled={!hasUnread} onMarkAllRead={actions.markAllRead} />,
        actionsTarget
      )
    : null

  const handlePopoverOpenChange = useLatestHandler(
    (key: string, open: boolean, restoreFocus = false) => {
      if (open) {
        setPopoverItem({ key, worktreeId: useAppStore.getState().activeWorktreeId, windowed })
        return
      }
      if (restoreFocus) {
        keyboard.restoreAfterDismiss(key)
      }
      setPopoverItem((current) => (current?.key === key ? null : current))
    }
  )
  const closePopover = useCallback(() => setPopoverItem(null), [])
  const firstRowKey = openEntries[0]?.key ?? null
  // Under Unreads only the reply an item left under reads the bot's list for it; after that the inbox's own list tells.
  const keptPastReply =
    unreadsOnly && opened?.kind === 'item' && (popoverItemKey !== openedKey || opened.gone === true)
  const renderRow = useCallback(
    (entry: ActivityInboxListRow) =>
      entry.kind === 'group' ? (
        <ActivityInboxGroupHeadingRow key={entry.key} heading={entry} onToggle={toggleGroup} />
      ) : (
        <ActivityInboxEntryRow
          key={entry.key}
          entry={entry}
          isFirst={entry.key === firstRowKey}
          selected={entry.key === selectedKey}
          popoverOpen={entry.key === popoverItemKey}
          keptLeft={keptPastReply ? keptItemLeft(entry) : undefined}
          onPopoverOpenChange={handlePopoverOpenChange}
          onClosePopover={closePopover}
          onOpened={keyboard.onOpened}
          onOpenThread={threadActions.selectThread}
        />
      ),
    [
      toggleGroup,
      firstRowKey,
      selectedKey,
      popoverItemKey,
      keptPastReply,
      handlePopoverOpenChange,
      closePopover,
      keyboard.onOpened,
      threadActions.selectThread
    ]
  )

  const bulk = useCallback(
    (action: Parameters<typeof actions.bulk>[0]) => {
      actions.bulk(action)
      // Clearing every row takes the toolbar with it: keep focus in Activity.
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          scrollRef.current?.focus({ preventScroll: true })
        }
      })
    },
    [actions]
  )
  const pickedEntries = pickableEntries.filter((entry) => pickedKeys.has(entry.key))
  const readCount = pickableEntries.filter((entry) => hasReadState(entry) && entry.read).length
  // With no rows at all, a saved filter is not what hides them: say caught up, not "no match".
  const filtersApplied =
    effectiveStatusFilter(view, statusFilter) !== 'all' ||
    searchQuery.trim().length > 0 ||
    sourceFilter.selected !== null
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {headerActions}
      <ActivityInboxHeaderCount
        rows={shownEntries}
        unreadsOnly={unreadsOnly}
        target={countTarget}
        pending={listPending}
      />
      {sources.bots.map(({ bot }) => (
        <ActivityInboxBotItemsReader key={botRefKey(bot)} bot={bot} onItems={onItems} />
      ))}
      <ActivityInboxViewHeader
        view={view}
        messageReadFailures={messageReadFailures}
        messagesUnknown={messagesUnknown}
        messagesOmitted={messagesOmitted}
      />
      {hasRows || filtersApplied || sourceFilter.hidden.size > 0 ? (
        <ActivityInboxToolbar
          pickedCount={pickedEntries.length}
          pickableCount={pickableEntries.length}
          readCount={readCount}
          pickedHasRead={pickedEntries.some((entry) => hasReadState(entry) && entry.read)}
          pickedHasUnread={pickedEntries.some((entry) => hasReadState(entry) && !entry.read)}
          pickedHasClearable={actions.hasClearable(pickedEntries)}
          unreadsOnly={unreadsOnly}
          onUnreadsOnlyChange={setUnreadsOnly}
          statusFilter={statusFilter}
          onStatusFilterChange={messagesOnly ? undefined : setStatusFilter}
          sourceFilter={sourceFilter}
          groupBy={groupBy}
          onGroupByChange={appStoreActions.setActivityInboxGroupBy}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onPickAll={actions.pickAll}
          onPickPreset={actions.pickPreset}
          onBulk={bulk}
        />
      ) : null}
      <ActivityInboxSourceChips filter={sourceFilter} />
      <div
        ref={attachScrollElement}
        data-activity-inbox-scroll={readFilter}
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pt-1.5 pb-2 outline-none scrollbar-sleek"
      >
        {shownEntries.length > 0 ? (
          <ActivityInboxRowHandlersContext.Provider value={actions.rowHandlers}>
            <div
              ref={listRef}
              role="list"
              aria-label={t('appRail.activity', 'Activity')}
              data-picking={pickedEntries.length > 0 ? 'true' : undefined}
              className="group/inbox isolate"
              onMouseDownCapture={keyboard.onClickCapture}
              onClickCapture={keyboard.onClickCapture}
              onKeyDown={keyboard.onKeyDown}
              onFocus={keyboard.onFocus}
              onBlur={keyboard.onBlur}
            >
              <VirtualizedList
                rows={listRows}
                minimumRows={unreadsOnly && popoverItem?.windowed ? 1 : undefined}
                getRowKey={getActivityInboxRowKey}
                renderRow={renderRow}
                scrollElement={scrollElement}
                estimateRowHeightPx={estimateActivityInboxRowHeight}
                activeRowKey={popoverItemKey ?? keyboard.focusedKey ?? undefined}
                revealActiveRowOnKeyChangeOnly
              />
            </div>
          </ActivityInboxRowHandlersContext.Provider>
        ) : (
          <ActivityInboxNoRows
            quiet={listPending || messagesUnknown}
            messagesOnly={messagesOnly}
            hasRows={hasRows}
            filtersApplied={filtersApplied}
            unreadsOnly={unreadsOnly}
            onClearFilters={() => {
              clearFilters()
              sourceFilter.setSelected(null)
            }}
            onShowHidden={
              !filtersApplied && sourceFilter.hidden.size > 0 && filteredEntries.length > 0
                ? sourceFilter.showAll
                : undefined
            }
            onShowRead={() => setUnreadsOnly(false)}
          />
        )}
      </div>
    </div>
  )
}
