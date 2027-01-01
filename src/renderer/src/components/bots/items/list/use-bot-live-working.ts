// Collects live working rows (Home Chat, Side Chats, group seats, workers, runs, threads) for one
// bot across same-window store state, cross-window session feeds, and bots.activity.
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { botHostTarget, botTarget } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { useBotOthersWorkScope, useBotOwnChats } from '@/lib/bot-own-work'
import { selectLiveAgentStatusEntriesForWorktree } from '@/lib/workspace/activity/worktree-agent-row-selectors'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import { isBotGroupMemberSession, type BotGroup } from '#shared/bots/groups/bot-group'
import { botWorkerChatMap } from '#shared/bots/groups/bot-group-items-scope'
import {
  collectBotExtraWorkingChatSessions,
  collectBotLiveWorkingRows,
  type BotLiveSessionInput,
  type BotLiveWorkingItemRef,
  type BotLiveWorkingRow
} from '#shared/bots/items/bot-item-live-working'
import {
  botGroupMemberSeats as collectBotGroupMemberSeats,
  botGroupsMemberSeats,
  movedBotGroupMemberSeats,
  type BotLiveGroupRoomSeat
} from '#shared/bots/items/bot-item-live-working-rules'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotActivity } from '#shared/bots/work/bot-activity-model'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotAutomation } from '../../automations/bot-automation-open'
import { useBotChatTree } from '../../chat-tree/use-bot-chat-tree'
import { openBotSession } from '../../chats/bot-session-open'
import {
  agentStatusEntryFromSessionSummary,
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
const NO_EXTRA_SESSIONS: readonly string[] = Object.freeze([])

export function botGroupMemberSeats(
  group: BotGroup,
  bot: Pick<Bot, 'id' | 'hostId'>
): BotLiveGroupRoomSeat[] {
  return collectBotGroupMemberSeats(group, bot, botGroupRoomLabel)
}

function useMovedGroupRoomFeedEntries(
  botHostId: ExecutionHostId,
  botId: string,
  seats: readonly BotLiveGroupRoomSeat[] | undefined,
  enabled: boolean
): readonly AgentStatusEntry[] {
  const ownership = useWindowOwnershipSnapshot()
  const movedSeats = useMemo(
    () =>
      enabled
        ? movedBotGroupMemberSeats(seats, botHostId, (wsId, hostId) =>
            isWorkspaceOwnedByThisWindow(folderWorkspaceKey(wsId), hostId, ownership)
          )
        : [],
    [enabled, seats, botHostId, ownership]
  )
  const hasMovedSeats = movedSeats.length > 0
  const feed = useMemo(
    () => (hasMovedSeats ? getStructuredAgentSessionStatusFeed(botHostTarget(botHostId)) : null),
    [hasMovedSeats, botHostId]
  )
  const roomMembers = useMemo(
    () => movedSeats.map((seat) => ({ botId, sessionId: seat.sessionId })),
    [botId, movedSeats]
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
  groupRooms
}: {
  bot: Bot
  active: boolean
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
  const groupFeedEntries = useMovedGroupRoomFeedEntries(bot.hostId, bot.id, groupRooms, active)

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
  const canonicalChatBySessionId = useMemo(() => {
    const map = new Map<string, string>()
    for (const chat of chats) {
      map.set(chat.chatId, chat.chatId)
      if (chat.liveSessionId) {
        map.set(chat.liveSessionId, chat.chatId)
      }
    }
    return map
  }, [chats])
  const canonicalChatOf = useCallback(
    (sessionId: string) => canonicalChatBySessionId.get(sessionId) ?? null,
    [canonicalChatBySessionId]
  )

  return { others, sessions, workers, canonicalChatOf }
}

export function useBotLiveWorking({
  bot,
  workingItems,
  activity,
  chatIds = null,
  enabled = true,
  groupRooms,
  itemOfDispatch,
  now
}: {
  bot: Bot
  workingItems: readonly BotLiveWorkingItemRef[]
  activity: Pick<BotActivity, 'workers' | 'inProgress'>
  chatIds?: readonly string[] | null
  enabled?: boolean
  groupRooms?: readonly BotLiveGroupRoomSeat[]
  itemOfDispatch?: (dispatchId: string) => Pick<BotItem, 'chat' | 'madeBy'> | null
  now: number
}): { rows: readonly BotLiveWorkingRow[]; extraWorkingSessions: readonly string[] } {
  const scopeActive = chatIds === null || chatIds.length > 0
  const listActive = enabled && scopeActive
  const { others, sessions, workers, canonicalChatOf } = useBotLiveSessionSources({
    bot,
    active: scopeActive,
    groupRooms
  })

  const rows = useMemo(() => {
    if (!listActive || !workers) {
      return NO_LIVE_ROWS
    }
    const next = collectBotLiveWorkingRows({
      bot,
      workingItems,
      activity,
      sessions,
      chatIds,
      others,
      workerChatOf: (workerKey) => workers.get(workerKey)?.chatId ?? null,
      itemOfDispatch,
      canonicalChatOf,
      now
    })
    return next.length > 0 ? next : NO_LIVE_ROWS
  }, [
    listActive,
    bot,
    workingItems,
    activity,
    sessions,
    chatIds,
    others,
    workers,
    itemOfDispatch,
    canonicalChatOf,
    now
  ])

  const extraWorkingSessions = useMemo(() => {
    if (!scopeActive || !workers) {
      return NO_EXTRA_SESSIONS
    }
    const next = collectBotExtraWorkingChatSessions({
      bot,
      activity,
      sessions,
      chatIds,
      others,
      workerChatOf: (workerKey) => workers.get(workerKey)?.chatId ?? null,
      itemOfDispatch,
      canonicalChatOf,
      now
    })
    return next.length > 0 ? next : NO_EXTRA_SESSIONS
  }, [
    scopeActive,
    bot,
    activity,
    sessions,
    chatIds,
    others,
    workers,
    itemOfDispatch,
    canonicalChatOf,
    now
  ])

  return { rows, extraWorkingSessions }
}

/** Collects live working rows for a single-bot panel while computing the unfiltered header
 *  working count increment before working-item deduplication from one shared subscription. */
export function useBotPanelLiveWorking({
  bot,
  workingItems,
  activity,
  chatIds = null,
  listEnabled,
  itemOfDispatch,
  now
}: {
  bot: Bot
  workingItems: readonly BotLiveWorkingItemRef[]
  activity: Pick<BotActivity, 'workers' | 'inProgress'>
  chatIds?: readonly string[] | null
  listEnabled: boolean
  itemOfDispatch?: (dispatchId: string) => Pick<BotItem, 'chat' | 'madeBy'> | null
  now: number
}): { liveWorking: readonly BotLiveWorkingRow[]; headerExtraWorking: number } {
  const listActive = listEnabled && (chatIds === null || chatIds.length > 0)
  const allGroups = useBotGroups()
  const botId = bot.id
  const botHostId = bot.hostId
  const groupRooms = useMemo(
    () => botGroupsMemberSeats(allGroups, { id: botId, hostId: botHostId }, botGroupRoomLabel),
    [allGroups, botId, botHostId]
  )
  const { others, sessions, workers, canonicalChatOf } = useBotLiveSessionSources({
    bot,
    active: true,
    groupRooms
  })

  const liveWorking = useMemo(() => {
    if (!listActive || !workers) {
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
      canonicalChatOf,
      now
    })
    return rows.length > 0 ? rows : NO_LIVE_ROWS
  }, [
    listActive,
    workers,
    chatIds,
    workingItems,
    bot,
    activity,
    sessions,
    others,
    itemOfDispatch,
    canonicalChatOf,
    now
  ])

  const headerExtraWorking = useMemo(() => {
    if (!workers) {
      return 0
    }
    return collectBotExtraWorkingChatSessions({
      bot,
      activity,
      sessions,
      chatIds: null,
      others,
      workerChatOf: (workerKey) => workers.get(workerKey)?.chatId ?? null,
      itemOfDispatch,
      canonicalChatOf,
      now
    }).length
  }, [workers, bot, activity, sessions, others, itemOfDispatch, canonicalChatOf, now])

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
    case 'group-room': {
      const targetGroup =
        group && group.id === target.groupId
          ? group
          : (readBotGroupsOnHost(bot.hostId)?.find((entry) => entry.id === target.groupId) ?? null)
      if (targetGroup) {
        void openBotGroup(targetGroup, target.threadId ?? targetGroup.id).catch(() =>
          openBotSession(bot, target.sessionId)
        )
      } else {
        openBotSession(bot, target.sessionId)
      }
      return
    }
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
