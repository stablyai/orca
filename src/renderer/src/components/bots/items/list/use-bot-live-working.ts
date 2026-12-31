// Collects live working rows (Home Chat, Side Chats, group seats, workers, runs, threads) for one
// bot across same-window store state, cross-window session feeds, and bots.activity.
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { botTarget } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { useBotOthersWorkScope, useBotOwnChats } from '@/lib/bot-own-work'
import { selectLiveAgentStatusEntriesForWorktree } from '@/lib/workspace/activity/worktree-agent-row-selectors'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import { botItemGroupOf, botItemStaleDays } from '#shared/bots/bot-item-groups'
import { isBotGroupMemberSession, type BotGroup } from '#shared/bots/groups/bot-group'
import { botWorkerChatMap } from '#shared/bots/groups/bot-group-items-scope'
import {
  botLiveWorkingExtraChatCount,
  collectBotHeaderLiveWorkingRows,
  collectBotLiveWorkingRows,
  type BotLiveSessionInput,
  type BotLiveWorkingItemRef,
  type BotLiveWorkingRow
} from '#shared/bots/items/bot-item-live-working'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotActivity } from '#shared/bots/work/bot-activity-model'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotAutomation } from '../../automations/bot-automation-open'
import { useBotChatTree } from '../../chat-tree/use-bot-chat-tree'
import { openBotSession } from '../../chats/bot-session-open'
import {
  agentStatusEntryFromSessionSummary,
  movedRoomFeed,
  subscribeRoomFeed,
  useBotHomeFeedAgentStatusEntries
} from '../../home-chat/bot-feed-home-status'
import {
  EMPTY_FEED_AGENT_STATUS_ENTRIES,
  sameFeedAgentStatusEntries
} from '../../home-chat/bot-feed-home-status-projection'
import { botWorkerRowOpener } from '../../work/bot-worker-open'

const NO_ENTRIES: readonly AgentStatusEntry[] = Object.freeze([])
const NO_LIVE_ROWS: readonly BotLiveWorkingRow[] = Object.freeze([])

type BotLiveGroupRoomSeat = {
  sessionId: string
  groupId: string
  threadId?: string
  roomLabel: string
}

export function botGroupMemberSeats(group: BotGroup, botId: string): BotLiveGroupRoomSeat[] {
  const seats: BotLiveGroupRoomSeat[] = []
  for (const member of group.members) {
    if (member.botId === botId) {
      seats.push({ sessionId: member.sessionId, groupId: group.id, roomLabel: group.name })
    }
  }
  for (const thread of group.threads ?? []) {
    for (const member of thread.members) {
      if (member.botId === botId) {
        seats.push({
          sessionId: member.sessionId,
          groupId: group.id,
          threadId: thread.id,
          roomLabel: botGroupRoomLabel(group, thread.id)
        })
      }
    }
  }
  return seats
}

function useMovedGroupRoomFeedEntries(
  group: BotGroup | null | undefined,
  botId: string,
  seats: readonly BotLiveGroupRoomSeat[] | undefined,
  enabled: boolean
): readonly AgentStatusEntry[] {
  const ownership = useWindowOwnershipSnapshot()
  const feed = useMemo(
    () => (enabled && group && seats && seats.length > 0 ? movedRoomFeed(group, ownership) : null),
    [enabled, group, seats, ownership]
  )
  const roomMembers = useMemo(
    () => (seats ?? []).map((seat) => ({ botId, sessionId: seat.sessionId })),
    [botId, seats]
  )
  const cacheRef = useRef<{
    feed: typeof feed
    entries: readonly AgentStatusEntry[]
  }>({ feed: null, entries: EMPTY_FEED_AGENT_STATUS_ENTRIES })

  const subscribe = useCallback(
    (listener: () => void) =>
      feed && roomMembers.length > 0
        ? subscribeRoomFeed(feed, roomMembers, listener)
        : subscribeToNothing(),
    [feed, roomMembers]
  )

  const getSnapshot = useCallback((): readonly AgentStatusEntry[] => {
    if (!feed || roomMembers.length === 0) {
      return EMPTY_FEED_AGENT_STATUS_ENTRIES
    }
    const snapshot = feed.getSnapshot()
    const next: AgentStatusEntry[] = []
    for (const { sessionId } of roomMembers) {
      const summary = snapshot.get(sessionId)
      if (summary) {
        next.push(agentStatusEntryFromSessionSummary(summary))
      }
    }
    const prev = cacheRef.current
    if (prev.feed === feed && sameFeedAgentStatusEntries(prev.entries, next)) {
      return prev.entries
    }
    const entries = next.length > 0 ? next : EMPTY_FEED_AGENT_STATUS_ENTRIES
    cacheRef.current = { feed, entries }
    return entries
  }, [feed, roomMembers])

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_FEED_AGENT_STATUS_ENTRIES)
}

function useBotLiveSessionSources({
  bot,
  active,
  group = null,
  groupRooms
}: {
  bot: Bot
  active: boolean
  group?: BotGroup | null
  groupRooms?: readonly BotLiveGroupRoomSeat[]
}) {
  const others = useBotOthersWorkScope(active ? bot : null)
  const { chats } = useBotChatTree(active ? bot : null)
  const ownChats = useBotOwnChats(active ? bot : null)
  const homeWorkspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const ownership = useWindowOwnershipSnapshot()
  const ownedHere = isWorkspaceOwnedByThisWindow(homeWorkspaceId, bot.hostId, ownership)

  const homeChatSessionId = bot.chatSessionId
  const paneKeys = useMemo(() => {
    if (!active) {
      return []
    }
    const keys = new Set<string>()
    if (homeChatSessionId) {
      keys.add(chatPaneKey(homeChatSessionId))
    }
    for (const chat of chats) {
      keys.add(chatPaneKey(chat.chatId))
      if (chat.liveSessionId) {
        keys.add(chatPaneKey(chat.liveSessionId))
      }
    }
    for (const chat of ownChats ?? []) {
      keys.add(chat.paneKey)
    }
    for (const seat of groupRooms ?? []) {
      keys.add(chatPaneKey(seat.sessionId))
    }
    return [...keys]
  }, [active, homeChatSessionId, chats, ownChats, groupRooms])

  const ownEntries = useAppStoreFieldsWhen(
    active && paneKeys.length > 0,
    ['agentStatusByPaneKey'],
    useShallow((state) =>
      paneKeys.flatMap((paneKey) => {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        return entry ? [entry] : []
      })
    ),
    NO_ENTRIES
  )

  const homeEntries = useAppStoreFieldsWhen(
    active,
    [
      'agentStatusByPaneKey',
      'migrationUnsupportedByPtyId',
      'tabsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (state) => selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId),
    NO_ENTRIES
  )

  const homeFeedEntries = useBotHomeFeedAgentStatusEntries(
    bot,
    homeWorkspaceId,
    active && !ownedHere
  )
  const groupFeedEntries = useMovedGroupRoomFeedEntries(group, bot.id, groupRooms, active)

  const sessions = useMemo(() => {
    if (!active) {
      return []
    }

    const chatBySessionId = new Map<string, (typeof chats)[number]>()
    for (const chat of chats) {
      chatBySessionId.set(chat.chatId, chat)
      if (chat.liveSessionId) {
        chatBySessionId.set(chat.liveSessionId, chat)
      }
    }
    const ownChatBySessionId = new Map<string, string>()
    for (const chat of ownChats ?? []) {
      const id = chatPaneKeySessionId(chat.paneKey)
      if (id) {
        ownChatBySessionId.set(id, chat.title)
      }
    }
    const groupSeatBySessionId = new Map<string, BotLiveGroupRoomSeat>()
    for (const seat of groupRooms ?? []) {
      groupSeatBySessionId.set(seat.sessionId, seat)
    }

    const entryBySessionId = new Map<string, AgentStatusEntry>()
    const recordEntry = (entry: AgentStatusEntry, fromHomeWorktree: boolean): void => {
      if (entry.orchestration?.dispatchId) {
        return
      }
      const sessionId = chatPaneKeySessionId(entry.paneKey)
      if (!sessionId || entryBySessionId.has(sessionId)) {
        return
      }
      if (
        fromHomeWorktree &&
        isBotGroupMemberSession(sessionId) &&
        !groupSeatBySessionId.has(sessionId) &&
        !ownChatBySessionId.has(sessionId)
      ) {
        return
      }
      entryBySessionId.set(sessionId, entry)
    }

    for (const entry of ownEntries) {
      recordEntry(entry, false)
    }
    for (const entry of homeEntries) {
      recordEntry(entry, true)
    }
    for (const entry of homeFeedEntries) {
      recordEntry(entry, false)
    }
    for (const entry of groupFeedEntries) {
      recordEntry(entry, false)
    }

    const next: BotLiveSessionInput[] = []
    for (const [sessionId, entry] of entryBySessionId) {
      const chat = chatBySessionId.get(sessionId)
      const groupSeat = groupSeatBySessionId.get(sessionId)
      const isHomeChat = sessionId === homeChatSessionId || chat?.origin === 'home'
      next.push({
        sessionId,
        chatId: chat?.chatId,
        isHomeChat,
        groupRoom: groupSeat
          ? {
              groupId: groupSeat.groupId,
              threadId: groupSeat.threadId,
              roomLabel: groupSeat.roomLabel
            }
          : undefined,
        title: groupSeat?.roomLabel ?? chat?.title ?? ownChatBySessionId.get(sessionId) ?? null,
        status: entry,
        waitsOnBackground: chat?.waitsOnBackground === true,
        closed: chat?.closed === true
      })
    }
    return next
  }, [
    active,
    homeChatSessionId,
    chats,
    ownChats,
    groupRooms,
    ownEntries,
    homeEntries,
    homeFeedEntries,
    groupFeedEntries
  ])

  const workers = useMemo(() => (active ? botWorkerChatMap(chats) : null), [active, chats])

  return { others, sessions, workers }
}

export function useBotLiveWorking({
  bot,
  workingItems,
  activity,
  chatIds = null,
  enabled = true,
  group = null,
  groupRooms,
  itemOfDispatch,
  now
}: {
  bot: Bot
  workingItems: readonly BotLiveWorkingItemRef[]
  activity: Pick<BotActivity, 'workers' | 'inProgress'>
  chatIds?: readonly string[] | null
  enabled?: boolean
  group?: BotGroup | null
  groupRooms?: readonly BotLiveGroupRoomSeat[]
  itemOfDispatch?: (dispatchId: string) => Pick<BotItem, 'chat' | 'madeBy'> | null
  now: number
}): readonly BotLiveWorkingRow[] {
  const active = enabled && (chatIds === null || chatIds.length > 0)
  const { others, sessions, workers } = useBotLiveSessionSources({ bot, active, group, groupRooms })

  return useMemo(() => {
    if (!active || !workers) {
      return NO_LIVE_ROWS
    }
    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems,
      activity,
      sessions,
      chatIds,
      others,
      workerChatOf: (workerKey) => workers.get(workerKey)?.chatId ?? null,
      itemOfDispatch,
      now
    })
    return rows.length > 0 ? rows : NO_LIVE_ROWS
  }, [active, bot, workingItems, activity, sessions, chatIds, others, workers, itemOfDispatch, now])
}

/** Collects live working rows for a single-bot panel while computing the unfiltered header
 *  working count increment from one shared store/feed subscription. */
export function useBotPanelLiveWorking({
  bot,
  workingItems,
  allItems,
  activity,
  chatIds = null,
  listEnabled,
  headerEnabled,
  itemOfDispatch,
  now
}: {
  bot: Bot
  workingItems: readonly BotLiveWorkingItemRef[]
  /** Unfiltered bot items for header deduplication when a list filter or teammate view is active. */
  allItems: readonly BotItem[] | null
  activity: Pick<BotActivity, 'workers' | 'inProgress'>
  chatIds?: readonly string[] | null
  listEnabled: boolean
  headerEnabled: boolean
  itemOfDispatch?: (dispatchId: string) => Pick<BotItem, 'chat' | 'madeBy'> | null
  now: number
}): { liveWorking: readonly BotLiveWorkingRow[]; headerExtraWorking: number } {
  const listActive = listEnabled && (chatIds === null || chatIds.length > 0)
  const reuseListWorking = listActive && chatIds === null
  const headerActive = headerEnabled && (reuseListWorking || allItems !== null)
  const active = listActive || headerActive
  const { others, sessions, workers } = useBotLiveSessionSources({ bot, active })
  const staleDays = botItemStaleDays(bot.itemsStale)
  const homeChatSessionId = bot.chatSessionId

  const headerWorkingItems = useMemo(
    () =>
      reuseListWorking
        ? workingItems
        : allItems
          ? allItems.filter((item) => botItemGroupOf(item, staleDays, now) === 'working')
          : null,
    [reuseListWorking, allItems, workingItems, staleDays, now]
  )

  const headerRows = useMemo(() => {
    if (!headerActive || !workers) {
      return NO_LIVE_ROWS
    }
    const rows = collectBotHeaderLiveWorkingRows({
      bot,
      unfilteredWorkingItems: headerWorkingItems,
      activity,
      sessions,
      others,
      workerChatOf: (workerKey) => workers.get(workerKey)?.chatId ?? null,
      itemOfDispatch,
      now
    })
    return rows.length > 0 ? rows : NO_LIVE_ROWS
  }, [
    headerActive,
    workers,
    bot,
    headerWorkingItems,
    activity,
    sessions,
    others,
    itemOfDispatch,
    now
  ])

  const liveWorking = useMemo(() => {
    if (!listActive || !workers) {
      return NO_LIVE_ROWS
    }
    if (headerActive && chatIds === null && workingItems === headerWorkingItems) {
      return headerRows
    }
    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems,
      activity,
      sessions,
      chatIds,
      others,
      workerChatOf: (workerKey) => workers.get(workerKey)?.chatId ?? null,
      itemOfDispatch,
      now
    })
    return rows.length > 0 ? rows : NO_LIVE_ROWS
  }, [
    listActive,
    workers,
    headerActive,
    chatIds,
    workingItems,
    headerWorkingItems,
    headerRows,
    bot,
    activity,
    sessions,
    others,
    itemOfDispatch,
    now
  ])

  const headerExtraWorking = useMemo(
    () => (headerActive ? botLiveWorkingExtraChatCount(headerRows, homeChatSessionId) : 0),
    [headerActive, headerRows, homeChatSessionId]
  )

  return { liveWorking, headerExtraWorking }
}

/** Opens a live working row's underlying chat, group room, worker pane, or automation run. */
export function openBotLiveWorkingRow(
  row: BotLiveWorkingRow,
  bot: Bot,
  group?: BotGroup | null
): void {
  const { target } = row
  switch (target.kind) {
    case 'home-chat':
      if (target.sessionId) {
        openBotSession(bot, target.sessionId)
      } else {
        void openBotHomeTab(bot)
      }
      return
    case 'session':
      openBotSession(bot, target.sessionId)
      return
    case 'group-room':
      if (group && group.id === target.groupId) {
        void openBotGroup(group, target.threadId ?? group.id).catch(() =>
          openBotSession(bot, target.sessionId)
        )
      } else {
        openBotSession(bot, target.sessionId)
      }
      return
    case 'worker':
      void botWorkerRowOpener(target.row, botTarget(bot))?.()
      return
    case 'automation-run':
      if (target.sessionId) {
        openBotSession(bot, target.sessionId)
      } else {
        openBotAutomation(bot.hostId, target.automationId, target.runId)
      }
      break
  }
}
