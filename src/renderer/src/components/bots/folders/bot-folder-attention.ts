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
  readBotPairedServerAsk,
  readBotItemsNeedingOwner,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type { Bot } from '../../../../../shared/bot-types'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  movedRoomFeed,
  readBotRoomStatus,
  subscribeRoomFeed
} from '../home-chat/bot-feed-home-status'
import {
  readPublishedBotNeedsYou,
  subscribeBotNeedsYou
} from '../needs-you/bot-needs-you-published'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import type { BotSidebarSelectionEntry as Entry } from '../sidebar/ordering/use-bot-sidebar-selection'

type Room = { group: BotGroup; threadId?: string; members: BotGroup['members'] }
export type FolderReview = { bots: Bot[]; permissions: ReadonlySet<string>; rooms: Room[] }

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
  let permissions: ReadonlySet<string> = new Set()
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
    const items = readBotItemsNeedingOwner(bot) ?? 0
    const asking = permissions.has(key) || readBotPairedServerAsk(bot)
    // The panel includes items and asks, but can lag behind a new host prompt.
    update(bot, Math.max(readPublishedBotNeedsYou(key) ?? 0, items + Number(asking)))
  }

  function syncPermissions(next: ReadonlySet<string>) {
    const previous = permissions
    permissions = next
    if (!notify) {
      return
    }
    for (const key of previous) {
      if (!next.has(key)) {
        refreshBot(key)
      }
    }
    for (const key of next) {
      if (!previous.has(key)) {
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
      const refresh = () => {
        const status = readBotRoomStatus(feed, members, view.getState().agentStatusByPaneKey)
        update(room, Number(status === 'permission'))
      }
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
    read: () => total,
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
  permissions: ReadonlySet<string>,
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
  const count = useAppViewExternalStore(attention.subscribe, attention.read)
  useLayoutEffect(() => attention.syncPermissions(permissions), [attention, permissions])
  return { count, waiting: attention.waiting }
}
