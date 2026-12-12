// A group's Items as one list: each member's items, asks and counts read as its own panel reads them
// (the same shared host reads), then merged. Read-only: the members' seen marks stay where they are.
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { BotItem } from '../../../../shared/bots/bot-items'
import {
  botItemsByDispatch,
  groupBotsItems,
  botItemsClosedInTimeOrder,
  type BotItemFilter,
  type BotItemGroups
} from '../../../../shared/bots/bot-item-groups'
import { botNeedChat } from '../../../../shared/bots/bot-group-items-scope'
import { isOpenBotItemStatus } from '../../../../shared/bots/bot-items'
import { useScopedMemberNow } from './bot-group-items-scope'
import type { BotNeedView } from './use-bot-now'
import type { BotHostReadState } from './use-bot-host-read'
import type { StoppedForSignIn } from './BotNeedRow'
import { botItemsLastRead, useBotItems } from './items/use-bot-items'
import { useBotItemsSeenMark } from './items/use-bot-items-seen-mark'
import {
  botItemsShownReadState,
  useBotItemsShownGroups,
  useBotItemsShownRead,
  type BotItemsClosedPage,
  type BotItemsShownList
} from './items/use-bot-items-shown-list'
import type { BotItemWalkList } from './items/use-bot-item-walk'

type MemberRead = {
  bot: Bot
  /** Its item read: loading, ready or failed. */
  state: BotHostReadState
  retry: () => void
  /** Null until its first read says where its seen mark was; its rows wait for it. */
  seenEventId: string | null
  list: Omit<BotItemsShownList, 'groups' | 'chatRead'>
  /** Its asks in the active chat scope, keys made unique across members. */
  needs: readonly BotNeedView[]
  stoppedForSignIn: readonly StoppedForSignIn[]
  /** Its Needs you count in the active chat scope (reader-owned asks plus Needs you items). */
  needsYou: number
  working: number
  chats: readonly BotChatTreeChat[]
  /** When it next runs something, for the header's Idle line. */
  nextAt: number | null
  offline: boolean
}

const MemberReader = memo(function MemberReader({
  bot,
  filter,
  now,
  report
}: {
  bot: Bot
  /** The chat scope and Needs you only; which bots show is the merge's choice. */
  filter: BotItemFilter
  now: number
  report: (key: string, read: MemberRead | null) => void
}): null {
  const memberKey = botRefKey(bot)
  const emptyScope = filter.chatIds !== null && filter.chatIds.length === 0
  // Only read the full bot list when unscoped so a failed secondary read never blocks retry.
  const items = useBotItems(filter.chatIds === null ? bot : null)
  const shownReadSource = useBotItemsShownRead(bot, items.read, filter)
  const shownRead = botItemsShownReadState(shownReadSource, items)
  const realSeen = useBotItemsSeenMark(
    bot,
    emptyScope ? null : shownReadSource.read,
    !emptyScope && shownRead.landed
  )
  const seenEventId = emptyScope ? '' : realSeen
  const list = useBotItemsShownGroups(bot, shownReadSource, filter, now, seenEventId ?? '')
  const offline = useBotHostOffline(bot.hostId)
  const { needs, stoppedForSignIn, needsYou, working, chats, nextAt } = useScopedMemberNow(
    bot,
    memberKey,
    filter.chatIds,
    shownReadSource.read?.items,
    list,
    now
  )
  const { retry } = shownRead
  // A kept list whose first refresh since opening failed counts as failed, so the group offers Retry as it
  // did when nothing was kept.
  const state: BotHostReadState = emptyScope
    ? 'ready'
    : shownRead.refreshFailed && !shownRead.landed
      ? 'failed'
      : shownRead.state
  // The list's parts, not the object the hook builds each render, so a report goes up only on change.
  const { read: listRead, scoped, items: listItems, shown, staleDays } = list
  const { closedTotal, loadMoreClosed, closedEnded, closedEndAt } = list
  const memberRead = useMemo<MemberRead>(
    () => ({
      bot,
      state,
      retry,
      seenEventId,
      list: {
        read: listRead,
        scoped,
        items: listItems,
        shown,
        staleDays,
        closedTotal,
        loadMoreClosed,
        closedEnded,
        closedEndAt
      },
      needs,
      stoppedForSignIn,
      needsYou,
      working,
      chats,
      nextAt,
      offline
    }),
    [
      bot,
      state,
      retry,
      seenEventId,
      listRead,
      scoped,
      listItems,
      shown,
      staleDays,
      closedTotal,
      loadMoreClosed,
      closedEnded,
      closedEndAt,
      needs,
      stoppedForSignIn,
      needsYou,
      working,
      chats,
      nextAt,
      offline
    ]
  )
  useEffect(() => {
    report(memberKey, memberRead)
  }, [report, memberKey, memberRead])
  useEffect(() => () => report(memberKey, null), [report, memberKey])
  return null
})

// Each read's seen marks by bot id, built the first time a list asks (so not while an item is open).
const seenIndexes = new WeakMap<readonly MemberRead[], Map<string, string | null>>()
function seenIndexOf(reads: readonly MemberRead[]): Map<string, string | null> {
  let index = seenIndexes.get(reads)
  if (!index) {
    index = new Map(reads.map((read) => [read.bot.id, read.seenEventId]))
    seenIndexes.set(reads, index)
  }
  return index
}

/** A member's loaded Closed items as the filter shows them, and whether it has more pages. */
function memberClosed(read: MemberRead): {
  closed: BotItem[]
  more: boolean
  endAt: number | null
} {
  return {
    closed: read.list.shown.filter((item) => item.status === 'done' || item.status === 'canceled'),
    more: !read.list.closedEnded,
    endAt: read.list.closedEndAt ?? null
  }
}

export type BotGroupItems = {
  /** Mount once: it reads every member. */
  readers: React.ReactNode
  /** The merged list, for the rows and the open item's walk. */
  list: BotItemWalkList & { groups: BotItemGroups }
  /** Every shown member's item read has landed with its seen mark. */
  ready: boolean
  /** A shown member's item read failed and none is left loading: its Retry. */
  failedRetry: (() => void) | null
  /** Every member read, filtered by chat only: for the Bot section's counts and the item's bot. */
  reads: readonly MemberRead[]
  /** Loaded items, the filter's bots only; Needs you only applied. */
  shown: readonly BotItem[]
  needs: readonly BotNeedView[]
  stoppedForSignIn: readonly StoppedForSignIn[]
  itemOf: (dispatchId: string) => BotItem | null
  needBot: (need: BotNeedView) => Bot
  /** Resolves an ask's originating chat id and chat tree entry, for outside source labels. */
  needChatOf: (need: BotNeedView) => { chatId: string | null; chat: BotChatTreeChat | null }
  botOf: (item: BotItem) => Bot
  /** The open item's bot; null for an item no read holds yet. */
  botOfUid: (uid: string) => Bot | null
  seenOf: (item: BotItem) => string
  /** Header counts across members in the active scope. */
  needsYou: number
  working: number
  /** The soonest run among the members, and whose. */
  next: { bot: Bot; at: number } | null
  /** Open items per member in the filter's chats. */
  openCounts: ReadonlyMap<string, number>
  /** A member's host is down: the list's actions are off. */
  offline: boolean
}

function useMemberReads(): {
  byBot: ReadonlyMap<string, MemberRead>
  report: (botId: string, read: MemberRead | null) => void
} {
  const [byBot, setByBot] = useState<ReadonlyMap<string, MemberRead>>(() => new Map())
  const mountedRef = useRef(true)
  const [pending] = useState(() => new Map<string, MemberRead | null>())
  const flushScheduledRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pending.clear()
    }
  }, [pending])
  const report = useCallback(
    (botId: string, read: MemberRead | null) => {
      pending.set(botId, read)
      if (flushScheduledRef.current) {
        return
      }
      flushScheduledRef.current = true
      // Coalesce reader fan-in outside passive effects and off DefaultLane so staggered SyncLane updates across many bots cannot trip React #185.
      queueMicrotask(() => {
        flushScheduledRef.current = false
        if (!mountedRef.current) {
          pending.clear()
          return
        }
        if (pending.size === 0) {
          return
        }
        const batch = [...pending.entries()]
        pending.clear()
        startTransition(() =>
          setByBot((current) => {
            let next: Map<string, MemberRead> | null = null
            for (const [id, value] of batch) {
              if (value ? current.get(id) === value : !current.has(id)) {
                continue
              }
              if (next === null) {
                next = new Map(current)
              }
              if (value) {
                next.set(id, value)
              } else {
                next.delete(id)
              }
            }
            return next ?? current
          })
        )
      })
    },
    [pending]
  )
  return { byBot, report }
}

export function useBotGroupItems(
  members: readonly Bot[],
  filter: BotItemFilter,
  now: number,
  chatIdsOf?: (bot: Bot) => readonly string[] | null
): BotGroupItems {
  const { byBot, report } = useMemberReads()
  const memberFilters = useMemo(
    () =>
      new Map(
        members.map((b) => [
          botRefKey(b),
          {
            chatIds: chatIdsOf ? chatIdsOf(b) : filter.chatIds,
            botIds: null,
            needsYou: filter.needsYou
          }
        ])
      ),
    [members, chatIdsOf, filter.chatIds, filter.needsYou]
  )
  const readers = useMemo(
    () =>
      members.map((bot) => (
        <MemberReader
          key={botRefKey(bot)}
          bot={bot}
          filter={memberFilters.get(botRefKey(bot))!}
          now={now}
          report={report}
        />
      )),
    [members, memberFilters, now, report]
  )
  const reads = useMemo(
    () => members.flatMap((b) => byBot.get(botRefKey(b)) ?? []),
    [members, byBot]
  )
  const shownBotIds = useMemo(
    () => (filter.botIds === null ? null : new Set(filter.botIds)),
    [filter.botIds]
  )
  const shownReads = useMemo(
    () => (shownBotIds === null ? reads : reads.filter((read) => shownBotIds.has(read.bot.id))),
    [reads, shownBotIds]
  )
  // Each drawn row asks for its bot's seen mark, again whenever the panel scrolls it into the drawn range.
  const seenOf = useCallback(
    (item: BotItem): string => seenIndexOf(shownReads).get(item.owner.botId) ?? '',
    [shownReads]
  )
  const shownMemberCount = useMemo(
    () =>
      shownBotIds === null
        ? members.length
        : members.filter((bot) => shownBotIds.has(bot.id)).length,
    [members, shownBotIds]
  )
  const ready =
    shownReads.length === shownMemberCount &&
    shownReads.every((read) => read.list.read !== null && read.seenEventId !== null)
  const groups = useMemo(() => {
    const grouped = groupBotsItems(
      shownReads.map((read) => ({
        items: read.list.shown,
        staleDays: read.list.staleDays,
        seenEventId: read.seenEventId ?? ''
      })),
      now
    )
    // Closed lists only what time order already settles across members; the rest waits for pages.
    const settled = new Set(
      botItemsClosedInTimeOrder(shownReads.map(memberClosed)).map((item) => item.uid)
    )
    return { ...grouped, closed: grouped.closed.filter((item) => settled.has(item.uid)) }
  }, [shownReads, now])
  // Whose each paged item is, before its member's read reports it: the walk opens it at once.
  const pagedOwners = useRef(new Map<string, string>())
  const loadMoreClosed = useMemo(() => {
    if (!shownReads.some((read) => read.list.loadMoreClosed)) {
      return null
    }
    // One page from each member with more, then what time order settles of everything loaded: the
    // walk takes the members it hasn't seen in that order, so Next steps back in time.
    return async (): Promise<BotItemsClosedPage> => {
      const members = await Promise.all(
        shownReads.map(async (read) => {
          const closed = memberClosed(read)
          if (!read.list.loadMoreClosed) {
            return closed
          }
          const page = await read.list.loadMoreClosed()
          return { closed: [...closed.closed, ...page.items], more: page.more, endAt: null }
        })
      )
      for (const item of members.flatMap((member) => member.closed)) {
        pagedOwners.current.set(item.uid, item.owner.botId)
      }
      return {
        items: botItemsClosedInTimeOrder(members),
        more: members.some((member) => member.more)
      }
    }
  }, [shownReads])
  const botByUid = useMemo(() => {
    const map = new Map<string, Bot>()
    for (const read of reads) {
      for (const item of read.list.items) {
        map.set(item.uid, read.bot)
      }
    }
    return map
  }, [reads])
  const botById = useMemo(() => new Map(members.map((bot) => [bot.id, bot])), [members])
  const needs = useMemo(() => shownReads.flatMap((read) => read.needs), [shownReads])
  const needReads = useMemo(
    () => new Map(shownReads.flatMap((read) => read.needs.map((need) => [need.key, read]))),
    [shownReads]
  )
  const itemOf = useMemo(() => {
    const byDispatch = botItemsByDispatch(reads.flatMap((read) => read.list.read?.items ?? []))
    return (dispatchId: string) => byDispatch.get(dispatchId) ?? null
  }, [reads])
  const needChatOf = useCallback(
    (need: BotNeedView) => {
      const r = needReads.get(need.key)
      const chatId = r
        ? botNeedChat(need, {
            homeChatId: r.bot.chatSessionId ?? null,
            itemOf,
            workerChatOf: (k) =>
              r.chats.find((c) => c.running.some((w) => w.key === k))?.chatId ?? null
          })
        : null
      return {
        chatId,
        chat: r && chatId ? (r.chats.find((c) => c.chatId === chatId) ?? null) : null
      }
    },
    [needReads, itemOf]
  )
  const needBot = useCallback((need: BotNeedView) => needReads.get(need.key)!.bot, [needReads])
  const botOf = useCallback((item: BotItem) => botById.get(item.owner.botId)!, [botById])
  const failed = shownReads.filter((read) => read.state === 'failed')
  const next = reads.reduce<{ bot: Bot; at: number } | null>(
    (soonest, read) =>
      read.nextAt !== null && (soonest === null || read.nextAt < soonest.at)
        ? { bot: read.bot, at: read.nextAt }
        : soonest,
    null
  )
  const openCounts = useMemo(
    () =>
      new Map(
        reads.map((r) => {
          const chats = memberFilters.get(botRefKey(r.bot))?.chatIds ?? filter.chatIds
          return [
            r.bot.id,
            r.list.items.filter(
              (i) => isOpenBotItemStatus(i.status) && (chats === null || chats.includes(i.chat.id))
            ).length
          ]
        })
      ),
    [reads, memberFilters, filter.chatIds]
  )
  return {
    readers,
    list: {
      groups,
      closedTotal: shownReads.reduce((sum, read) => sum + read.list.closedTotal, 0),
      loadMoreClosed,
      closedEnded: shownReads.every((read) => read.list.closedEnded)
    },
    ready,
    failedRetry: failed.length > 0 ? () => failed.forEach((read) => read.retry()) : null,
    reads,
    shown: useMemo(() => shownReads.flatMap((read) => read.list.shown), [shownReads]),
    needs,
    stoppedForSignIn: useMemo(
      () => shownReads.flatMap((read) => read.stoppedForSignIn),
      [shownReads]
    ),
    itemOf,
    // Built from the same asks and items: every one listed is a member's own.
    needBot,
    needChatOf,
    botOf,
    botOfUid: (uid) => {
      const owner = pagedOwners.current.get(uid)
      return (
        botByUid.get(uid) ??
        (owner ? (botById.get(owner) ?? null) : null) ??
        members.find((b) => botItemsLastRead(b)?.some((i) => i.uid === uid)) ??
        null
      )
    },
    seenOf,
    needsYou: reads.reduce((sum, read) => sum + read.needsYou, 0),
    working: reads.reduce((sum, read) => sum + read.working, 0),
    next,
    openCounts,
    offline: shownReads.some((read) => read.offline)
  }
}
