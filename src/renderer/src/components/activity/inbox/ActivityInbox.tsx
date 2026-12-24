// Activity with the app rail on: one flat list of notifications, newest first. Read rows stay, at a lighter title
// weight, until you clear them; Unreads hides read news but keeps to-dos and every bot item still in Needs you, and
// lists unread above read. Never a monitor of what is running.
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
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { getFocusedAgentPaneKeyForWorktree } from '@/components/sidebar/workspace-card/activity/focused-agent-row-highlight'
import type { ThreadReadFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { useAllAgentPaneThreads } from '../threads/use-agent-pane-threads'
import { useActivityThreadActionBindings } from '../thread-list/use-activity-thread-action-bindings'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { Bot } from '../../../../../shared/bot-types'
import { botOfWorkspace } from './activity-inbox-bot-workspace'
import { withOpenedEntry } from './activity-inbox-opened'
import { agentEntriesOf, type AgentEntryCache } from './activity-inbox-agent-entries'
import { ActivityInboxBotItemsReader, useActivityInboxBotSources } from './ActivityInboxBotRows'
import { ActivityInboxEntryRow, type ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxEmpty } from './ActivityInboxEmpty'
import { ActivityInboxHeaderCount } from './ActivityInboxHeaderCount'
import { ActivityInboxMarkAllRead } from './ActivityInboxMarkAllRead'
import { ActivityInboxToolbar } from './ActivityInboxToolbar'
import { filterActivityInboxEntries } from './activity-inbox-filters'
import { ActivityInboxRowHandlersContext } from './ActivityInboxRowControls'
import { useActivityInboxActions } from './use-activity-inbox-actions'
import {
  advanceBotItemCursors,
  buildBotItemEntries,
  pruneBotItemMarks,
  type ItemEntry
} from './activity-inbox-bot-item-reads'
import { holdActivityInboxOpen } from './activity-inbox-open'
import { isActivityInboxEntryNews } from './activity-inbox-entry-state'
import {
  createActivityInboxSelection,
  useActivityInboxPickedKeys
} from './activity-inbox-selection'
import { useActivityInboxKeyboard } from './use-activity-inbox-keyboard'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { useActivityInboxBulk } from './use-activity-inbox-bulk'
import { useActivityInboxAllChats, useActivityInboxListRow } from './use-activity-inbox-all-chats'
import type { ActivityInboxListRow } from './activity-inbox-groups'
import { useActivityInboxPopoverToggle } from './use-activity-inbox-popover-toggle'
import {
  NO_ACTIVITY_INBOX_RANKS,
  orderActivityInboxEntries,
  sameActivityInboxRanks,
  type ActivityInboxRanks
} from './activity-inbox-order'
import { appStoreActions } from '@/store/actions'

const NO_BOTS: readonly Bot[] = []
const NO_KEYS: ReadonlySet<string> = new Set()
// Title, two body lines and the context line; rows measure themselves once mounted.
const ROW_HEIGHT_ESTIMATE_PX = 96
const getActivityInboxRowKey = (row: ActivityInboxListRow): string => row.key

/**
 * Agents waiting on you, bots' items in Needs you, access requests, and finished turns, in one list, unread
 * above read and newest first in each. A bot's own chats and workspaces show as that bot; dispatched child
 * workers never show.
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
  // The row you last opened from this list; kept listed and highlighted until you open another or leave.
  const [opened, setOpened] = useState<ActivityInboxEntry | null>(null)
  const [popoverItem, setPopoverItem] = useState<{
    key: string
    worktreeId: string | null
  } | null>(null)
  const openedKey = opened?.key ?? null
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  // Clear popover state when navigating to a different workspace so switching back never reopens a stale popover.
  if (popoverItem && popoverItem.worktreeId !== activeWorktreeId) {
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
  // The rail's mark pruner stands down while this one prunes.
  useEffect(holdActivityInboxOpen, [])

  // Which bot a workspace belongs to reads its nesting and its host's status: recompute when either changes.
  const lineage = useAppStoreWithHostStatuses((s, statuses) =>
    selectSidebarLineageParentIdentities(s, statuses)
  )
  const folders = useAppStore(selectFolderWorkspaces)
  const worktreeRows = useAppStore(selectWorktreesByRepo)
  const detectedRows = useAppStore(selectDetectedWorktreesByRepo)
  const showAllChats = useAppStoreKey('activityInboxShowAllChats')
  // One status change rebuilds one entry: unchanged threads keep their object, and so their cached entry.
  const agentEntryCache = useMemo<AgentEntryCache>(
    () => recomputeOn([bots, lineage, folders, worktreeRows, detectedRows], () => new WeakMap()),
    [bots, lineage, folders, worktreeRows, detectedRows]
  )
  const { entries: agentEntries, hiddenUnread } = useMemo(
    () => agentEntriesOf(allThreads, bots, agentEntryCache, showAllChats),
    [allThreads, bots, agentEntryCache, showAllChats]
  )
  // Item rows only for bots the dot counts (live, unpaused, with items needing you).
  const countedBotsByKey = useMemo(
    () => new Map(sources.bots.map(({ bot }) => [botRefKey(bot), bot])),
    [sources.bots]
  )
  const entries = useMemo(
    () =>
      recomputeOn([seenVersion], () => {
        const all: ActivityInboxEntry[] = [
          ...agentEntries,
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
        const botOfThread = (thread: AgentPaneThread): Bot | null =>
          botOfWorkspace(useAppStore.getState(), bots, thread.worktree)
        return withOpenedEntry(all, opened, allThreads, botOfThread)
      }),
    [
      agentEntries,
      itemsByBot,
      countedBotsByKey,
      itemMarks,
      seenVersion,
      sources.requests,
      bots,
      opened,
      openedKey,
      allThreads
    ]
  )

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
  const [searchQuery, setSearchQuery] = useState('')
  // Rows opened while Unreads is on stay, drawn read, until you flip it or leave Activity: none jumps away mid-read.
  const [keptWhileUnreadsOnly, setKeptWhileUnreadsOnly] = useState<ReadonlySet<string>>(NO_KEYS)
  const keepListed = useCallback(
    (keys: readonly string[]) => {
      if (!unreadsOnly || keys.length === 0) {
        return
      }
      setKeptWhileUnreadsOnly((previous) => new Set([...previous, ...keys]))
    },
    [unreadsOnly]
  )
  // Unread above read, each row keeping its group for the visit: reading one never moves it (see the order).
  // The groups are React state, moved on only once a render commits, so a render React discards changes none.
  const [committedRanks, setCommittedRanks] = useState<ActivityInboxRanks>(NO_ACTIVITY_INBOX_RANKS)
  const setUnreadsOnly = useCallback(
    (on: boolean) => {
      setKeptWhileUnreadsOnly(NO_KEYS)
      // Flipping the view regroups, as kept rows reset with it.
      setCommittedRanks(NO_ACTIVITY_INBOX_RANKS)
      setReadFilter(on ? 'unread' : 'all')
    },
    [setReadFilter]
  )
  // On every entry, filtered or not, so a filter or search never drops a row's group.
  const ordering = useMemo(
    () => orderActivityInboxEntries(committedRanks, entries, unreadsOnly),
    [committedRanks, entries, unreadsOnly]
  )
  useEffect(() => {
    // Only a change commits: committing equal ranks would render again for nothing.
    if (!sameActivityInboxRanks(committedRanks, ordering.ranks)) {
      setCommittedRanks(ordering.ranks)
    }
  }, [committedRanks, ordering.ranks])
  const orderedEntries = ordering.ordered
  // Unreads is a filter too: clearing leaves nothing hiding rows.
  const clearFilters = useCallback(() => {
    setStatusFilter('all')
    setSearchQuery('')
    setUnreadsOnly(false)
  }, [setStatusFilter, setUnreadsOnly])
  const filteredEntries = useMemo(
    () =>
      filterActivityInboxEntries(orderedEntries, {
        unreadsOnly,
        keptWhileUnreadsOnly,
        statusFilter,
        searchQuery
      }),
    [orderedEntries, unreadsOnly, keptWhileUnreadsOnly, statusFilter, searchQuery]
  )
  const { shownEntries, listRows, setShowAllChats } = useActivityInboxAllChats({
    filteredEntries,
    showAllChats,
    setKeptWhileUnreadsOnly,
    setCommittedRanks,
    setOpened
  })

  const [selection] = useState(createActivityInboxSelection)
  const pickableEntries = useMemo(
    () => shownEntries.filter(isActivityInboxEntryNews),
    [shownEntries]
  )
  useLayoutEffect(() => {
    selection.setPickable(pickableEntries.map((entry) => entry.key))
  }, [selection, pickableEntries])
  const pickedKeys = useActivityInboxPickedKeys(selection)

  const agentThreads = useMemo(() => agentEntries.map((entry) => entry.thread), [agentEntries])
  // To-dos are left alone: an agent blocked on you stays unread until you open it or answer it. So is a running chat.
  const markAllReadThreads = useMemo(
    () => [
      ...agentEntries.filter((entry) => !entry.todo && !entry.running).map((entry) => entry.thread),
      ...hiddenUnread
    ],
    [agentEntries, hiddenUnread]
  )
  const threadActions = useActivityThreadActionBindings({
    visibleThreads: agentThreads,
    markAllReadThreads,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents
  })
  const unreadItemRows = useMemo(
    () =>
      entries.filter(
        (entry): entry is ItemEntry =>
          entry.kind === 'item' && !entry.gone && !entry.todo && !entry.read
      ),
    [entries]
  )
  // To-dos (access requests, an older host's items) are left alone by Mark all read, so they never keep it enabled.
  const hasUnread = threadActions.hasUnreadThreads || unreadItemRows.length > 0

  const actions = useActivityInboxActions({
    shownEntries,
    itemsByBot,
    unreadItemRows,
    threadActions,
    selection,
    unreadsOnly,
    keptWhileUnreadsOnly,
    keepListed,
    openedKey,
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
  const orderedKeys = useMemo(() => shownEntries.map((entry) => entry.key), [shownEntries])
  const keyboard = useActivityInboxKeyboard({
    listRef,
    fallbackFocusRef: scrollRef,
    orderedKeys,
    onToggleRead: actions.toggleReadByKey,
    onClear: actions.clearByKey,
    onPick: actions.pickByKey,
    onDropPicks: actions.dropPicks,
    onMarkAllRead: actions.markAllRead
  })

  // A bot whose items are still being read may hold the only rows: say nothing rather than "all caught up".
  const itemsPending = sources.bots.some(({ bot }) => !itemsByBot.get(botRefKey(bot))?.items)
  const hasRows = entries.length > 0
  const headerActions = actionsTarget
    ? createPortal(
        <ActivityInboxMarkAllRead disabled={!hasUnread} onMarkAllRead={actions.markAllRead} />,
        actionsTarget
      )
    : null

  const handlePopoverOpenChange = useActivityInboxPopoverToggle(setPopoverItem)
  const closePopover = useCallback(() => setPopoverItem(null), [])
  const firstRowKey = listRows[0]?.key ?? null
  const renderRow = useCallback(
    (entry: ActivityInboxEntry) => (
      <ActivityInboxEntryRow
        key={entry.key}
        entry={entry}
        isFirst={entry.key === firstRowKey}
        selected={entry.key === selectedKey}
        popoverOpen={entry.key === popoverItemKey}
        onPopoverOpenChange={handlePopoverOpenChange}
        onClosePopover={closePopover}
        onOpened={actions.openEntry}
        onOpenThread={threadActions.selectThread}
      />
    ),
    [
      firstRowKey,
      selectedKey,
      popoverItemKey,
      handlePopoverOpenChange,
      closePopover,
      actions.openEntry,
      threadActions.selectThread
    ]
  )
  const renderListRow = useActivityInboxListRow(renderRow)

  const bulk = useActivityInboxBulk(actions, scrollRef)
  const pickedEntries = pickableEntries.filter((entry) => pickedKeys.has(entry.key))
  const readCount = pickableEntries.filter((entry) => entry.kind !== 'access' && entry.read).length
  // With no rows at all, a saved filter is not what hides them: say caught up, not "no match".
  const filtersApplied = statusFilter !== 'all' || searchQuery.trim().length > 0
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {headerActions}
      <ActivityInboxHeaderCount rows={shownEntries} target={countTarget} pending={itemsPending} />
      {sources.bots.map(({ bot }) => (
        <ActivityInboxBotItemsReader key={botRefKey(bot)} bot={bot} onItems={onItems} />
      ))}
      {/* With only unlisted chats the toolbar stays: its menu is the way to show them. */}
      {hasRows || statusFilter !== 'all' || allThreads.length > 0 ? (
        <ActivityInboxToolbar
          pickedCount={pickedEntries.length}
          pickableCount={pickableEntries.length}
          readCount={readCount}
          pickedHasRead={pickedEntries.some((entry) => entry.kind !== 'access' && entry.read)}
          pickedHasUnread={pickedEntries.some((entry) => entry.kind !== 'access' && !entry.read)}
          pickedHasClearable={actions.hasClearable(pickedEntries)}
          unreadsOnly={unreadsOnly}
          onUnreadsOnlyChange={setUnreadsOnly}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          showAllChats={showAllChats}
          onShowAllChatsChange={setShowAllChats}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onPickAll={actions.pickAll}
          onPickPreset={actions.pickPreset}
          onBulk={bulk}
        />
      ) : null}
      <div
        ref={attachScrollElement}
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
              onKeyDown={keyboard.onKeyDown}
              onFocus={keyboard.onFocus}
            >
              <VirtualizedList
                rows={listRows}
                getRowKey={getActivityInboxRowKey}
                renderRow={renderListRow}
                scrollElement={scrollElement}
                estimateRowHeightPx={ROW_HEIGHT_ESTIMATE_PX}
                activeRowKey={popoverItemKey ?? keyboard.focusedKey ?? undefined}
                revealActiveRowOnKeyChangeOnly
              />
            </div>
          </ActivityInboxRowHandlersContext.Provider>
        ) : itemsPending ? null : (
          <ActivityInboxEmpty
            showAllChats={showAllChats}
            onClearFilters={hasRows && filtersApplied ? clearFilters : undefined}
            onShowRead={unreadsOnly && hasRows ? () => setUnreadsOnly(false) : undefined}
          />
        )}
      </div>
    </div>
  )
}
