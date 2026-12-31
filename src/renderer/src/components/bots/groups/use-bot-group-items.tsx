// A group's Items as one list: each member's items, asks and counts read as its own panel reads them
// (the same shared host reads), then merged. Read-only: the members' seen marks stay where they are.
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotLiveWorkingRow } from '#shared/bots/items/bot-item-live-working'
import { isOpenBotItemStatus, type BotItem } from '../../../../../shared/bots/items/bot-items'
import {
  botItemInChats,
  botItemsByDispatch,
  groupBotsItems,
  botItemsClosedInTimeOrder,
  type BotItemFilter,
  type BotItemGroups
} from '../../../../../shared/bots/bot-item-groups'
import { botGroupCountedSessions } from '../../../../../shared/bots/groups/bot-group-items-scope'
import type { BotGroupCountedSessions } from '../../../../../shared/bots/groups/bot-group-status'
import {
  useGroupPagedClosedItems,
  useScopedMemberNow,
  type ResolvedNeedChat
} from './bot-group-items-scope'
import { createGroupSeenLookup } from './bot-group-seen-lookup'
import type { GroupClosedMemberRead } from './bot-group-closed-page-load'
import type { BotNeedView } from '../needs-you/use-bot-now'
import type { BotHostReadState } from '../hosts/use-bot-host-read'
import type { StoppedForSignIn } from '../needs-you/BotNeedRow'
import { scopedBotItemsReadKey } from '../items/list/bot-items-kept-cache'
import { useBotItems } from '../items/list/use-bot-items'
import { botGroupMemberSeats, useBotLiveWorking } from '../items/list/use-bot-live-working'
import { useBotItemsSeenMark } from '../items/list/use-bot-items-seen-mark'
import { useBotActivity } from '../work/use-bot-activity'
import {
  botItemsShownReadState,
  useBotItemsShownGroups,
  useBotItemsShownRead,
  type BotItemsShownList
} from '../items/list/use-bot-items-shown-list'
import type { BotItemWalkList } from '../items/use-bot-item-walk'

/** One member as the group panel reads it. */
type MemberRead = GroupClosedMemberRead & {
  /** Its item read: loading, ready or failed. */
  state: BotHostReadState
  retry: () => void
  /** Null until its first read says where its seen mark was; its rows wait for it. */
  seenEventId: string | null
  needsYouOnly: boolean
  list: Omit<BotItemsShownList, 'groups' | 'chatRead'>
  /** Its asks in the active chat scope, keys made unique across members. */
  needs: readonly BotNeedView[]
  needChats: ReadonlyMap<string, ResolvedNeedChat>
  stoppedForSignIn: readonly StoppedForSignIn[]
  /** Its Needs you count in the active chat scope (reader-owned asks plus Needs you items). */
  needsYou: number
  working: number
  /** The chat sessions those two counts include, one per line. */
  countedNeeds: string
  countedWorking: string
  /** When it next runs something, for the header's Idle line. */
  nextAt: number | null
  /** Live working rows for this member in the active chat scope (before Needs you filter). */
  liveWorking: readonly BotLiveWorkingRow[]
  /** False while a group-scoped member's chat tree has not loaded yet. */
  chatReady: boolean
  offline: boolean
}

const MemberReader = memo(function MemberReader({
  group,
  bot,
  filter,
  now,
  report
}: {
  group: BotGroup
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
  const itemsFresh = shownRead.landed && !shownRead.refreshFailed
  const retryItems =
    shownRead.refreshFailed || shownRead.state === 'failed' ? shownRead.retry : null
  const seenRead = emptyScope ? null : shownReadSource.read
  const realSeen = useBotItemsSeenMark(bot, seenRead, !emptyScope && shownRead.landed)
  const seenEventId = emptyScope ? '' : realSeen
  const list = useBotItemsShownGroups(bot, shownReadSource, filter, now, seenEventId ?? '')
  const offline = useBotHostOffline(bot.hostId)
  const { chatIds } = filter
  const readItems = shownReadSource.read?.items
  const scopedNow = useScopedMemberNow(bot, memberKey, chatIds, readItems, list, shownRead, now)
  const activity = useBotActivity(bot)
  // The list's parts, not the object the hook builds each render, so a report goes up only on change.
  const { read: listRead, scoped, items: listItems, shown, staleDays } = list
  const { closedTotal, loadMoreClosed, closedEnded, closedEndAt } = list
  const botId = bot.id
  const botHostId = bot.hostId
  const groupRooms = useMemo(
    () => botGroupMemberSeats(group, { id: botId, hostId: botHostId }),
    [group, botId, botHostId]
  )
  const workingItems = useMemo(
    () =>
      listItems.filter(
        (item) => item.status === 'working' && (chatIds === null || botItemInChats(item, chatIds))
      ),
    [listItems, chatIds]
  )
  const byDispatch = useMemo(() => botItemsByDispatch(readItems ?? []), [readItems])
  const itemOfDispatch = useCallback((id: string) => byDispatch.get(id) ?? null, [byDispatch])
  const { rows: liveWorking, extraWorkingSessions } = useBotLiveWorking({
    bot,
    workingItems,
    activity,
    chatIds,
    enabled: !emptyScope && listRead !== null && seenEventId !== null,
    groupRooms,
    itemOfDispatch,
    now
  })
  const scopeKey = scopedBotItemsReadKey(bot, chatIds, 'default')
  const memberRead = useMemo<MemberRead>(() => {
    // Side chats, group room seats, and `/clear` Home Chat successors are not counted in
    // botNow/botScopedOwnWork; add them before working-item dedupe and mark countedWorking.
    const countedWorking = [scopedNow.countedWorking, ...extraWorkingSessions]
      .filter(Boolean)
      .join('\n')
    return {
      bot,
      itemsFresh,
      retryItems,
      seenEventId,
      scopeKey,
      needsYouOnly: filter.needsYou,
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
      ...scopedNow,
      working: scopedNow.working + extraWorkingSessions.length,
      countedWorking,
      liveWorking,
      offline
    }
  }, [
    bot,
    itemsFresh,
    retryItems,
    seenEventId,
    scopeKey,
    filter.needsYou,
    listRead,
    scoped,
    listItems,
    shown,
    staleDays,
    closedTotal,
    loadMoreClosed,
    closedEnded,
    closedEndAt,
    scopedNow,
    extraWorkingSessions,
    liveWorking,
    offline
  ])
  useEffect(() => {
    report(memberKey, memberRead)
  }, [report, memberKey, memberRead])
  useEffect(() => () => report(memberKey, null), [report, memberKey])
  return null
})

/** A member's loaded Closed items as the filter shows them, and whether it has more pages. */
function memberClosed(read: MemberRead) {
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
  needChatOf: (need: BotNeedView) => ResolvedNeedChat
  botOf: (item: BotItem) => Bot
  liveBotOf: (row: BotLiveWorkingRow) => Bot | null
  /** Live working rows across shown members (empty when Needs you only is on). */
  liveWorking: readonly BotLiveWorkingRow[]
  /** The open item's bot; null for an item no read holds yet. */
  botOfUid: (uid: string) => Bot | null
  seenOf: (item: BotItem) => string
  /** Header counts across members in the active scope. */
  needsYou: number
  working: number
  countedSessions: BotGroupCountedSessions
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
  group: BotGroup,
  members: readonly Bot[],
  filter: Pick<BotItemFilter, 'botIds' | 'needsYou'>,
  now: number,
  chatIdsOf?: (bot: Bot) => readonly string[] | null,
  // Disconnects prune the visible filter, but only a new selection should cancel the whole page.
  selectedBotIds?: BotItemFilter['botIds']
): BotGroupItems {
  const { byBot, report } = useMemberReads()
  const memberFilters = useMemo(
    () =>
      new Map(
        members.map((b) => [
          botRefKey(b),
          { chatIds: chatIdsOf?.(b) ?? null, botIds: null, needsYou: filter.needsYou }
        ])
      ),
    [members, chatIdsOf, filter.needsYou]
  )
  const readers = useMemo(
    () =>
      members.map((bot) => (
        <MemberReader
          key={botRefKey(bot)}
          group={group}
          bot={bot}
          filter={memberFilters.get(botRefKey(bot))!}
          now={now}
          report={report}
        />
      )),
    [group, members, memberFilters, now, report]
  )
  const memberScopes = useMemo(
    () =>
      new Map(
        members.map((bot) => {
          const key = botRefKey(bot)
          return [key, scopedBotItemsReadKey(bot, memberFilters.get(key)!.chatIds, 'default')]
        })
      ),
    [members, memberFilters]
  )
  const reads = useMemo(
    () =>
      members.flatMap((bot) => {
        const key = botRefKey(bot)
        const read = byBot.get(key)
        const filter = memberFilters.get(key)!
        return read &&
          read.scopeKey === memberScopes.get(key) &&
          read.needsYouOnly === filter.needsYou
          ? [read]
          : []
      }),
    [members, byBot, memberFilters, memberScopes]
  )
  const shownBotIds = useMemo(
    () => (filter.botIds === null ? null : new Set(filter.botIds)),
    [filter.botIds]
  )
  const shownReads = useMemo(
    () => (shownBotIds === null ? reads : reads.filter((read) => shownBotIds.has(read.bot.id))),
    [reads, shownBotIds]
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
    shownReads.every(
      (read) => read.list.read !== null && read.seenEventId !== null && read.chatReady
    )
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
  const botByUid = useMemo(() => {
    const map = new Map<string, Bot>()
    for (const read of reads) {
      read.list.items.forEach((item) => map.set(item.uid, read.bot))
    }
    return map
  }, [reads])
  const seenOf = useMemo(() => createGroupSeenLookup(shownReads), [shownReads])
  const view = chatIdsOf ? 'group' : 'all'
  const { botOfUid, ...paging } = useGroupPagedClosedItems(
    shownReads,
    memberScopes,
    { view, botIds: selectedBotIds ?? filter.botIds, needsYou: filter.needsYou },
    botByUid,
    memberClosed
  )
  const botById = useMemo(() => new Map(members.map((bot) => [bot.id, bot])), [members])
  const botByRef = useMemo(() => new Map(members.map((bot) => [botRefKey(bot), bot])), [members])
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
    (need: BotNeedView): ResolvedNeedChat =>
      needReads.get(need.key)?.needChats.get(need.key) ?? { chatId: null, chat: null },
    [needReads]
  )
  const needBot = useCallback((need: BotNeedView) => needReads.get(need.key)!.bot, [needReads])
  const botOf = useCallback(
    (item: BotItem) => botByUid.get(item.uid) ?? botById.get(item.owner.botId)!,
    [botByUid, botById]
  )
  const liveBotOf = useCallback(
    (row: BotLiveWorkingRow) =>
      botByRef.get(botRefKey({ hostId: row.hostId, id: row.botId })) ?? null,
    [botByRef]
  )
  const liveWorking = useMemo(
    () =>
      filter.needsYou
        ? []
        : shownReads
            .flatMap((read) => read.liveWorking)
            .toSorted(
              (a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0) || a.key.localeCompare(b.key)
            ),
    [filter.needsYou, shownReads]
  )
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
          const c = memberFilters.get(botRefKey(r.bot))?.chatIds ?? null
          const n =
            r.list.items.filter(
              (i) => isOpenBotItemStatus(i.status) && (c === null || botItemInChats(i, c))
            ).length + r.liveWorking.length
          return [botRefKey(r.bot), n]
        })
      ),
    [reads, memberFilters]
  )
  const countedSessions = useMemo(() => botGroupCountedSessions(reads), [reads])
  return {
    readers,
    list: {
      groups,
      closedTotal: shownReads.reduce((sum, read) => sum + read.list.closedTotal, 0),
      ...paging,
      closedEnded:
        shownReads.length === shownMemberCount && shownReads.every((read) => read.list.closedEnded)
    },
    ready,
    failedRetry:
      failed.length > 0 && !shownReads.some((read) => read.state === 'loading')
        ? () => failed.forEach((read) => read.retry())
        : null,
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
    liveBotOf,
    liveWorking,
    botOfUid,
    seenOf,
    needsYou: reads.reduce((sum, read) => sum + read.needsYou, 0),
    working: reads.reduce((sum, read) => sum + read.working, 0),
    countedSessions,
    next,
    openCounts,
    offline: shownReads.some((read) => read.offline)
  }
}
