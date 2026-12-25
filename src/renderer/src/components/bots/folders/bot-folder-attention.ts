import { useLayoutEffect, useMemo } from 'react'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'
import { askSet, subscribeBotAttention } from '@/lib/bot-catalog-attention'
import { botRefKey } from '@/lib/bot-hosts'
import {
  readLiveBotHostIds,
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
import { subscribeBotNeedsYou } from '../needs-you/bot-needs-you-published'
import { botNeedsYouCount } from '../../bot-needs-you-read'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import type { BotSidebarSelectionEntry as Entry } from '../sidebar/ordering/use-bot-sidebar-selection'

type Room = { group: BotGroup; threadId?: string; members: BotGroup['members'] }
/** Waiting panes for each bot, by `botRefKey`; a bot with none is left out. */
export type BotAskPanes = ReadonlyMap<string, readonly (string | null)[]>
/** The sidebar's own input is the `BotAskPanes` map; a bare set (one entry per asking bot) is still
 *  accepted so tests and render-only callers need not build pane lists. */
export type BotAskPermissions = BotAskPanes | ReadonlySet<string>
/** Live waiting panes for `key` under either permissions shape. */
function isAskPanes(permissions: BotAskPermissions): permissions is BotAskPanes {
  return typeof (permissions as BotAskPanes).get === 'function'
}

export function askPaneCount(permissions: BotAskPermissions, key: string): number {
  return isAskPanes(permissions) ? (permissions.get(key)?.length ?? 0) : Number(permissions.has(key))
}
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

  function refreshBot(key: string) {
    const bot = bots.get(key)
    if (!bot) {
      return
    }
    update(bot, botNeedsYouCount(bot, permissions))
  }

  function roomCount(room: Room, feed = movedRoomFeed(room.group, ownership)): number {
    const status = readBotRoomStatus(feed, room.members, view.getState().agentStatusByPaneKey)
    return Number(status === 'permission')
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
        : [...bots.values()].reduce((sum, bot) => sum + botNeedsYouCount(bot, asks), 0) +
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
  permissions: BotAskPermissions,
  indexed = false
) {
  const asks = useMemo<BotAskPanes>(
    () =>
      isAskPanes(permissions)
        ? permissions
        : new Map([...permissions].map((key): [string, (string | null)[]] => [key, [null]])),
    [permissions]
  )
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
  const count = useAppViewExternalStore(attention.subscribe, () => attention.read(asks))
  useLayoutEffect(() => attention.syncPermissions(asks), [attention, asks])
  return { count, waiting: attention.waiting }
}
export { useFolderRunning, type FolderRunning } from './bot-folder-running'
