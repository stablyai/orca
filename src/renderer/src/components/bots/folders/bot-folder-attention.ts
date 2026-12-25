import { useCallback, useLayoutEffect, useMemo } from 'react'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { askSet, subscribeBotAttention } from '@/lib/bot-catalog-attention'
import { botHostTarget, botRefKey } from '@/lib/bot-hosts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  readLiveBotHostIds,
  readBotPairedServerAsk,
  readBotItemsNeedingOwner,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { Bot } from '../../../../../shared/bot-types'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  botHomeFeedAgentStatusEntries,
  movedRoomFeed,
  readBotRoomStatus,
  subscribeRoomFeed
} from '../home-chat/bot-feed-home-status'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  botAttentionCount,
  readPublishedBotNeedsYou,
  subscribeBotNeedsYou
} from '../needs-you/bot-needs-you-published'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import type { BotSidebarSelectionEntry as Entry } from '../sidebar/ordering/use-bot-sidebar-selection'

type Room = { group: BotGroup; threadId?: string; members: BotGroup['members'] }
/** Waiting panes for each bot, by `botRefKey`; a bot with none is left out. */
export type BotAskPanes = ReadonlyMap<string, readonly (string | null)[]>
export type FolderReview = { bots: Bot[]; permissions: BotAskPanes; rooms: Room[] }

function folderAttention(
  owners: (Bot | BotGroup)[],
  view: AppStateView,
  ownership: WindowOwnershipSnapshot
) {
  const bots = new Map<string, Bot>()
  const rooms: Room[] = []
  for (const owner of owners) {
    if ('paused' in owner) {
      if (!owner.paused) {
        bots.set(botRefKey(owner), owner)
      }
    } else {
      rooms.push({ group: owner, members: owner.members })
      for (const thread of owner.threads ?? []) {
        rooms.push({ group: owner, threadId: thread.id, members: thread.members })
      }
    }
  }

  const counts = new Map<Bot | Room, number>()
  let total = 0
  let notify: (() => void) | undefined
  let permissions: BotAskPanes = new Map()
  function update(item: Bot | Room, count: number) {
    const before = counts.get(item) ?? 0
    if (before !== count) {
      counts.set(item, count)
      total += count - before
      notify?.()
    }
  }

  function botCount(key: string, bot: Bot, asks: BotAskPanes): number {
    return botAttentionCount(
      readPublishedBotNeedsYou(key),
      readBotItemsNeedingOwner(bot),
      readBotPairedServerAsk(bot),
      asks.get(key)?.length ?? 0
    )
  }

  function roomCount(room: Room, feed = movedRoomFeed(room.group, ownership)): number {
    const status = readBotRoomStatus(feed, room.members, view.getState().agentStatusByPaneKey)
    return Number(status === 'permission')
  }

  function refreshBot(key: string) {
    const bot = bots.get(key)
    if (bot) {
      update(bot, botCount(key, bot, permissions))
    }
  }

  function syncPermissions(next: BotAskPanes) {
    const previous = permissions
    permissions = next
    if (!notify) {
      return
    }
    for (const key of bots.keys()) {
      if (previous.get(key)?.length !== next.get(key)?.length) {
        refreshBot(key)
      }
    }
  }

  function subscribe(listener: () => void) {
    const stops: (() => void)[] = []
    if (bots.size) {
      stops.push(subscribeBotAttention(refreshBot), subscribeBotNeedsYou(refreshBot))
      bots.forEach((_, key) => refreshBot(key))
    }
    for (const room of rooms) {
      const { members } = room
      const feed = movedRoomFeed(room.group, ownership)
      const refresh = () => update(room, roomCount(room, feed))
      if (feed) {
        stops.push(subscribeRoomFeed(feed, members, refresh))
      } else {
        for (const { sessionId } of members) {
          stops.push(
            view.getState().agentStatusByPaneKey.subscribe(chatPaneKey(sessionId), refresh)
          )
        }
      }
      refresh()
    }
    notify = listener
    return () => {
      notify = undefined
      stops.forEach((stop) => stop())
    }
  }

  return {
    subscribe,
    /** Counted directly until subscribed, so a row's first paint already has its badge. */
    read: (asks: BotAskPanes) =>
      notify
        ? total
        : [...bots].reduce((sum, [key, bot]) => sum + botCount(key, bot, asks), 0) +
          rooms.reduce((sum, room) => sum + roomCount(room), 0),
    syncPermissions,
    waiting: (): FolderReview => ({
      bots: Array.from(bots.values()).filter((bot) => counts.get(bot)),
      permissions,
      rooms: rooms.filter((room) => counts.get(room))
    })
  }
}

/** `indexed`: for the Pinned union, which can span many bots and hosts. */
export function useFolderAttention(
  members: readonly Entry[],
  permissions: BotAskPanes,
  indexed = false
) {
  const view = useAppStateView()
  const hosts = useAppViewExternalStore(subscribeToBotChanges, readLiveBotHostIds)
  const live = useMemo(
    () =>
      members
        .map((e) => (e.kind === 'bot' ? e.bot : e.group))
        .filter(({ hostId }) => (indexed ? askSet(hosts).has(hostId) : hosts.includes(hostId))),
    [members, hosts, indexed]
  )
  const owners = useShallow((items: (Bot | BotGroup)[]) => items)(live)
  const ownership = useWindowOwnershipSnapshot()
  const attention = useMemo(
    () => folderAttention(owners, view, ownership),
    [owners, view, ownership]
  )
  const count = useAppViewExternalStore(attention.subscribe, () => attention.read(permissions))
  useLayoutEffect(() => attention.syncPermissions(permissions), [attention, permissions])
  return { count, waiting: attention.waiting }
}

/** What a folder's bots are doing inside their homes, for the folder row's dot, spinner and bell
 *  badges. All three read the pane keys the agent-status projection lists for each home (the same
 *  source `useBotHomeStatus` reads) and the unread-completion markers keyed by the same pane keys:
 *  `sessions` are live rows in state `working`, `runningBots` are the bots with at least one of
 *  them (one per bot, main chat included), and `doneUnread` are rows in state `done` that still
 *  carry a marker. */
export type FolderRunning = { sessions: number; runningBots: number; doneUnread: number }

type BotHomeGroup = {
  homeKey: string
  memberId: string
  /** Host of the bot's home, to find its home's status feed when another window owns it. */
  hostId: ExecutionHostId
}

/** The home a member bot runs in; paused bots never run and groups have no home of their own. */
function runningGroups(members: readonly Entry[]): BotHomeGroup[] {
  return members.flatMap((entry) =>
    entry.kind === 'bot' && !entry.bot.paused
      ? [
          {
            homeKey: folderWorkspaceKey(entry.home.id),
            memberId: entry.id,
            hostId: entry.bot.hostId
          }
        ]
      : []
  )
}

/** The rows of one home as this window can see them: its own agent-status projection while this
 *  window owns the home, else the host's live session feed (the same split `useBotHomeStatus`
 *  uses: another window's home keeps no rows in this store). */
type HomeSource =
  | { kind: 'local' }
  | { kind: 'feed'; feed: ReturnType<typeof getStructuredAgentSessionStatusFeed> }

type RunningGroup = BotHomeGroup & { source: HomeSource }

function withSources(
  groups: readonly BotHomeGroup[],
  ownership: ReturnType<typeof useWindowOwnershipSnapshot>
): RunningGroup[] {
  return groups.map((group) => ({
    ...group,
    source: isWorkspaceOwnedByThisWindow(group.homeKey, group.hostId, ownership)
      ? { kind: 'local' }
      : { kind: 'feed', feed: getStructuredAgentSessionStatusFeed(botHostTarget(group.hostId)) }
  }))
}

function homeEntries(
  group: RunningGroup,
  statuses: ReturnType<AppStateView['getState']>['agentStatusByPaneKey']
): readonly AgentStatusEntry[] {
  return group.source.kind === 'feed'
    ? botHomeFeedAgentStatusEntries(group.source.feed.getSnapshot(), group.homeKey)
    : statuses.projection.entries(group.homeKey, statuses)
}

/** Reads the three counts from one store snapshot. The returned reader keeps its last answer for
 *  as long as this `view` and these homes last, and hands back the same object when the counts
 *  have not changed: `useSyncExternalStore` compares snapshots with `Object.is`, so a fresh object
 *  on every call would re-render until React's loop guard trips ("The result of getSnapshot should
 *  be cached to avoid an infinite loop"). */
function folderRunningReader(view: AppStateView, groups: readonly RunningGroup[]) {
  let last: FolderRunning | null = null
  return (): FolderRunning => {
    const state = view.getState()
    const statuses = state.agentStatusByPaneKey
    const unreadDone = state.unreadAgentCompletionPanes
    let sessions = 0
    let runningBots = 0
    let doneUnread = 0
    const seen = new Set<string>()
    const workingBots = new Set<string>()
    for (const group of groups) {
      for (const entry of homeEntries(group, statuses)) {
        if (entry.state === 'working') {
          workingBots.add(group.memberId)
        }
        if (seen.has(entry.paneKey)) {
          continue
        }
        seen.add(entry.paneKey)
        if (entry.state === 'working') {
          sessions += 1
        } else if (entry.state === 'done' && unreadDone[entry.paneKey]) {
          doneUnread += 1
        }
      }
    }
    runningBots = workingBots.size
    if (
      last &&
      last.sessions === sessions &&
      last.runningBots === runningBots &&
      last.doneUnread === doneUnread
    ) {
      return last
    }
    last = { sessions, runningBots, doneUnread }
    return last
  }
}

/** Wakes `listener` when the host feed changes any session that belongs to `homeKey` now or did
 *  before: a session leaving the home is a change for it too. Activates the feed while subscribed. */
function subscribeHomeFeed(
  feed: ReturnType<typeof getStructuredAgentSessionStatusFeed>,
  homeKey: string,
  listener: () => void
): (() => void)[] {
  const tracked = new Set<string>()
  const refresh = (): void => {
    tracked.clear()
    for (const summary of feed.getSnapshot().values()) {
      if (summary.workspaceId === homeKey) {
        tracked.add(summary.sessionId)
      }
    }
  }
  refresh()
  const unsubscribe = feed.subscribe((change) => {
    const relevant =
      change === null ||
      Array.from(change).some(
        (sessionId) =>
          tracked.has(sessionId) || feed.getSnapshot().get(sessionId)?.workspaceId === homeKey
      )
    if (relevant) {
      refresh()
      listener()
    }
  })
  return [feed.activate(), unsubscribe]
}

export function useFolderRunning(members: readonly Entry[]): FolderRunning {
  const view = useAppStateView()
  const ownership = useWindowOwnershipSnapshot()
  const groups = useMemo(() => withSources(runningGroups(members), ownership), [members, ownership])
  const subscribe = useCallback(
    (listener: () => void) => {
      const statuses = view.getState().agentStatusByPaneKey
      const localHomes: string[] = []
      const stops: (() => void)[] = []
      for (const group of groups) {
        if (group.source.kind === 'local') {
          localHomes.push(group.homeKey)
          continue
        }
        stops.push(...subscribeHomeFeed(group.source.feed, group.homeKey, listener))
      }
      stops.push(
        ...Array.from(new Set(localHomes), (homeKey) =>
          statuses.projection.subscribe(`keys\0${homeKey}`, listener)
        )
      )
      stops.push(statuses.subscribeChanges(listener))
      // Acknowledging a finished session clears its marker without touching any status row, so the
      // bell count also listens to the markers themselves.
      stops.push(subscribeAppStoreKeys(['unreadAgentCompletionPanes'], listener))
      return () => stops.forEach((stop) => stop())
    },
    [view, groups]
  )
  const read = useMemo(() => folderRunningReader(view, groups), [view, groups])
  return useAppViewExternalStore(subscribe, read)
}
