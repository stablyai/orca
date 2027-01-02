import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject
} from 'react'
import { AppState } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { botWorkerChatMap } from '#shared/bots/groups/bot-group-items-scope'
import {
  botItemInChats,
  botItemsByDispatch,
  botItemStaleDays,
  botItemsClosedInTimeOrder,
  filterBotItems,
  groupBotsItems,
  isBotItemUnseen,
  NO_BOT_ITEM_READ_MARKS,
  withBotItemRead
} from '#shared/bots/bot-item-groups'
import { mergeBotItemsByUid } from '#shared/bots/items/bot-item-merge'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botGroupHostMemberBots } from '#shared/bots/groups/bot-group-roster'
import { readHostMethodReply } from '../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botActivityRead, type SheetActivity } from './core/bot-sheet-operations'
import type { BotGroupItemReads } from './use-mobile-bot-group-transcript'
import type { PhoneBot } from './core/host-bots-operations'
import { usePhoneBotChatTree, type PhoneBotChatTree } from './chat-tree/use-phone-bot-chat-tree'
import {
  needsYouAskKey,
  needsYouAskWorker,
  usePhoneNeedsYouAsks,
  type PhoneAsk
} from './items/phone-needs-you-asks'
import { useNeedsYouUnanswered } from './items/needs-you-held-answers'
import { botItemsQueryKey, usePhoneBotItems, type PhoneBotItems } from './items/use-phone-bot-items'
import { useBotGroupItemsScope } from './bot-group-items-scope-store'
import { groupItemsFresh, memberItemReads } from './phone-group-items-freshness'
import { phoneAskChatId, useMobileGroupList } from './phone-group-item-source'
import { recomputeOn } from '../hooks/recompute-on'
export { memberItemReads } from './phone-group-items-freshness'

const groupAskKey = ({ ask }: { ask: PhoneAsk }): string => needsYouAskKey(ask)
const groupAskWorker = ({ ask }: { ask: PhoneAsk }) => needsYouAskWorker(ask)

/** A member's ask read count: its item reads', and its chats' own. */
function memberAskReads(reads: BotGroupItemReads, botId: string): number {
  return memberItemReads(reads, botId) + reads.asks.all + (reads.asks.bots[botId] ?? 0)
}

/** A member's workers as its Activity reads them, for which of their asks are approvals. */
function useMemberWorkers(
  client: RpcClient | null,
  botId: string,
  showing: boolean,
  reads: number
): SheetActivity['workers'] | undefined {
  const [workers, setWorkers] = useState<SheetActivity['workers']>()
  useEffect(() => {
    if (!showing || !client) {
      return
    }
    let current = true
    botActivityRead
      .request(client, { botId })
      .then((reply) => {
        const answer = readHostMethodReply(reply, botActivityRead.interpret)
        // A failed read keeps the last one: its asks still list, as waits rather than approvals.
        if (current && answer.kind === 'answered') {
          setWorkers(answer.value.activity.workers)
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [client, botId, showing, reads])
  return workers
}

const MemberItemsReader = memo(function MemberItemsReader({
  client,
  hostKey,
  botId,
  chatIds,
  allPeople,
  offlineGroupChats,
  itemsShowing,
  showing,
  reads,
  askReads,
  report,
  forget
}: {
  client: RpcClient | null
  hostKey: string
  botId: string
  chatIds: readonly string[] | null
  allPeople: boolean
  offlineGroupChats: readonly string[] | null
  itemsShowing: boolean
  showing: boolean
  reads: number
  askReads: number
  forget: (botId: string) => void
  report: (
    botId: string,
    items: PhoneBotItems,
    asks: readonly PhoneAsk[],
    tree: PhoneBotChatTree
  ) => void
}) {
  useLayoutEffect(() => () => forget(botId), [botId, forget])
  const cache = useQueryClient()
  const current = usePhoneBotItems({
    client,
    hostKey,
    botId,
    chatIds,
    allPeople,
    showing: itemsShowing,
    reads
  })
  // Everywhere includes the group. Its own cache may still be restoring from the phone.
  const retained =
    !current.read && offlineGroupChats
      ? cache.getQueryData<BotItemsListRead>(botItemsQueryKey(hostKey, botId, offlineGroupChats))
      : null
  const items = retained ? { ...current, read: retained } : current
  const tree = usePhoneBotChatTree({ client, botId, showing, reads: askReads })
  const workers = useMemberWorkers(client, botId, showing, askReads)
  const chats = tree.kind === 'tree' ? tree.chats : null
  const allItems = items.read?.items
  const { asks: all } = usePhoneNeedsYouAsks({
    client: showing ? client : null,
    chats,
    workers,
    items: allItems,
    access: null,
    itemCount: 0
  })
  const asks = useMemo(() => {
    if (chatIds === null) {
      return all
    }
    const byDispatch = botItemsByDispatch(allItems ?? [])
    const under = botWorkerChatMap(chats ?? [])
    const home = chats?.find((c) => c.origin === 'home')?.chatId ?? null
    return all.filter((ask) => {
      const id = phoneAskChatId(ask, home, byDispatch, under)
      return id !== null && chatIds.includes(id)
    })
  }, [all, chatIds, chats, allItems])
  // Runs each render; the panel redraws only when a read itself changed.
  useEffect(() => report(botId, items, asks, tree))
  return null
})

export function useMobileBotGroupItems({
  visible,
  online = true,
  client,
  hostKey,
  executionHost,
  groupId,
  bots,
  reads: incomingReads,
  memberIds,
  now
}: {
  visible: boolean
  online?: boolean
  client: RpcClient | null
  /** The phone's key for the group's host (`hostBotsKey`). */
  hostKey: string
  executionHost?: ExecutionHostId
  groupId: string
  bots: readonly PhoneBot[]
  reads: BotGroupItemReads
  /** Set to the members read here, so a notice re-reads only theirs. */
  memberIds: RefObject<readonly string[]>
  now: number
}) {
  const settledRef = useRef(true)
  const relayed = executionHost !== undefined && executionHost !== LOCAL_EXECUTION_HOST_ID
  const reads = useRelayedGroupItemReads(incomingReads, visible, online, relayed, settledRef)
  const [groupAttempt, setGroupAttempt] = useState(0)
  const groupState = useMobileGroupList(visible, client, groupId, reads.rooms, groupAttempt)
  const { group, allGroups, groupChatIds, groupError } = groupState

  const [filterGroupId, setFilterGroupId] = useState(groupId)
  const { scope, setScope } = useBotGroupItemsScope(hostKey, groupId)
  const [pickedIds, setBotIds] = useState<readonly string[] | null>(null)
  const [needsYouOnly, setNeedsYouOnly] = useState(false)
  if (filterGroupId !== groupId) {
    setFilterGroupId(groupId)
    setBotIds(null)
    setNeedsYouOnly(false)
  }
  // Items are read from this host, which holds only its own members'.
  const members = useMemo(() => (group ? botGroupHostMemberBots(group, bots) : []), [group, bots])
  useEffect(() => {
    memberIds.current = members.map((bot) => bot.id)
  }, [memberIds, members])
  const picked = members.filter((bot) => pickedIds?.includes(bot.id))
  // Picked bots that left the group drop out; none left is every member, as the desktop's filter.
  const botIds =
    picked.length > 0 && picked.length < members.length ? picked.map((bot) => bot.id) : null
  const shownBots = botIds === null ? members : picked

  const memberReads = useRef(new Map<string, PhoneBotItems>())
  const memberAsks = useRef(new Map<string, readonly PhoneAsk[]>())
  const memberTrees = useRef(new Map<string, PhoneBotChatTree>())
  const [version, setVersion] = useState(0)
  const forget = useRef((botId: string) => {
    memberReads.current.delete(botId)
    memberAsks.current.delete(botId)
    memberTrees.current.delete(botId)
  }).current
  const report = useRef(
    (botId: string, items: PhoneBotItems, asks: readonly PhoneAsk[], tree: PhoneBotChatTree) => {
      const last = memberReads.current.get(botId)
      const lastAsks = memberAsks.current.get(botId)
      const lastTree = memberTrees.current.get(botId)
      memberReads.current.set(botId, items)
      memberAsks.current.set(botId, asks)
      memberTrees.current.set(botId, tree)
      if (
        // Two empty lists are the same.
        (lastAsks !== asks && ((lastAsks?.length ?? 0) > 0 || asks.length > 0)) ||
        lastTree?.currentReads !== tree.currentReads ||
        lastTree?.refreshFailed !== tree.refreshFailed ||
        last?.read !== items.read ||
        last.error !== items.error ||
        last.currentReads !== items.currentReads ||
        // A page read again holds other rows at the same length; two empty lists are the same.
        (last.items !== items.items && (last.items.length > 0 || items.items.length > 0)) ||
        (last.loadMoreClosed === null) !== (items.loadMoreClosed === null)
      ) {
        setVersion((version) => version + 1)
      }
    }
  ).current
  const readOf = (bot: PhoneBot) => memberReads.current.get(bot.id)

  const shownKey = shownBots.map((bot) => bot.id).join('\n')
  // Merged once per read or filter change: the room redraws this on every keystroke.
  const {
    shownReads,
    groups,
    ownerOf,
    byDispatch,
    workerChatByBot,
    askBots,
    asks: listed
  } = useMemo(
    () =>
      recomputeOn([version, members, shownKey], () => {
        const shownReads = shownBots.flatMap((bot) => {
          const items = memberReads.current.get(bot.id)
          return items?.read ? [{ bot, items, read: items.read }] : []
        })
        const perBot = shownReads.map(({ bot, items, read }) => ({
          items: filterBotItems(mergeBotItemsByUid(read.items, items.items), {
            chatIds: scope === 'group' ? groupChatIds : null,
            botIds: null,
            needsYou: needsYouOnly
          }),
          staleDays: botItemStaleDays(bot.itemsStale),
          seenEventId: read.seenEventId,
          more: items.loadMoreClosed !== null
        }))
        const grouped = groupBotsItems(perBot, now)
        // Each member pages its own Closed, so only what time order has settled shows, as on the desktop.
        const groups = {
          ...grouped,
          closed: botItemsClosedInTimeOrder(
            perBot.map(({ items, more }) => ({
              closed: items.filter((item) => item.status === 'done' || item.status === 'canceled'),
              more
            }))
          )
        }
        const ownerOf = new Map(
          shownReads.flatMap(({ bot, items, read }) =>
            [...read.items, ...items.items].map((item) => [item.uid, bot] as const)
          )
        )
        const byDispatch = botItemsByDispatch(shownReads.flatMap(({ read }) => read.items))
        const workerChatByBot = new Map(
          shownBots.map((b) => {
            const tr = memberTrees.current.get(b.id)
            return [b.id, botWorkerChatMap(tr?.kind === 'tree' ? tr.chats : [])] as const
          })
        )
        // Keyed by member too: two bots' chats can share an ask's key.
        const asks = shownBots.flatMap((bot) =>
          (memberAsks.current.get(bot.id) ?? []).map((ask) => ({
            ask: { ...ask, key: `${bot.id}:${ask.key}` },
            bot
          }))
        )
        // Ownership stays the same while an answer hides a row.
        const askBots = new Map(asks.map(({ ask, bot }) => [ask.key, bot]))
        return { shownReads, groups, ownerOf, byDispatch, workerChatByBot, askBots, asks }
        // `version` stands for the member reads (a ref, so a report never loops), `shownKey` for the shown bots.
      }),
    [version, members, shownKey, scope, groupChatIds, needsYouOnly, now]
  )
  // Answered here under the member-prefixed keys the group's rows answer with.
  const asks = useNeedsYouUnanswered(listed, groupAskKey, groupAskWorker, true)
  const waitingAsks = useNeedsYouUnanswered(listed, groupAskKey, groupAskWorker)
  const [readMarks, noteRead] = useReducer(withBotItemRead, NO_BOT_ITEM_READ_MARKS)
  const isUnseen = (item: BotItem) => {
    const owner = ownerOf.get(item.uid)
    const seen = owner ? readOf(owner)?.read?.seenEventId : undefined
    return seen !== undefined && isBotItemUnseen(item, seen, readMarks)
  }
  const allRead = group !== null && shownReads.length === shownBots.length
  const failed =
    groupError !== null ||
    shownBots.some(
      (bot) =>
        (readOf(bot)?.error ?? null) !== null ||
        memberTrees.current.get(bot.id)?.refreshFailed === true
    )
  const fresh =
    !failed &&
    groupItemsFresh(shownBots, reads, memberReads.current) &&
    shownBots.every(
      (bot) => memberTrees.current.get(bot.id)?.currentReads === memberAskReads(reads, bot.id)
    )
  useEffect(() => {
    settledRef.current = allRead && fresh
  }, [allRead, fresh])
  const filterOn = scope === 'all' || botIds !== null || needsYouOnly
  const clearFilter = () => {
    setScope('group')
    setBotIds(null)
    setNeedsYouOnly(false)
  }
  const closedTotal = needsYouOnly
    ? groups.closed.length
    : shownReads.reduce(
        (sum, { read }) => sum + (read.counts.done ?? 0) + (read.counts.canceled ?? 0),
        0
      )
  const moreClosed = shownBots.flatMap((bot) => readOf(bot)?.loadMoreClosed ?? [])
  const retry = () => {
    setGroupAttempt((attempt) => attempt + 1)
    shownBots.forEach((bot) => {
      readOf(bot)?.retry()
      memberTrees.current.get(bot.id)?.retry()
    })
  }
  const openCount = (bot: PhoneBot) => {
    const chats = scope === 'group' ? groupChatIds : null
    return (
      readOf(bot)?.read?.items.filter(
        (i) =>
          i.status !== 'done' && i.status !== 'canceled' && (!chats || botItemInChats(i, chats))
      ).length ?? 0
    )
  }
  // Direct rooms refresh reads on reconnect. A relay polls only after the first read settles.
  const readers = members.map((bot) => (
    <MemberItemsReader
      key={bot.id}
      client={client}
      hostKey={hostKey}
      botId={bot.id}
      chatIds={scope === 'group' ? groupChatIds : null}
      allPeople={!bot.shareViewer}
      offlineGroupChats={!online && scope === 'all' ? groupChatIds : null}
      itemsShowing={
        visible &&
        (online || !relayed || readOf(bot)?.currentReads === memberItemReads(reads, bot.id))
      }
      showing={visible}
      reads={memberItemReads(reads, bot.id)}
      askReads={memberAskReads(reads, bot.id)}
      report={report}
      forget={forget}
    />
  ))
  return {
    group,
    allGroups,
    groupChatIds,
    reads,
    members,
    scope,
    setScope,
    botIds,
    setBotIds,
    needsYouOnly,
    setNeedsYouOnly,
    groups,
    ownerOf,
    byDispatch,
    workerChatByBot,
    asks,
    waitingAsks,
    askBots,
    isUnseen,
    noteRead,
    allRead,
    failed,
    fresh,
    error:
      groupError ?? shownBots.map((bot) => readOf(bot)?.error).find((error) => error != null) ?? '',
    filterOn,
    clearFilter,
    closedTotal,
    moreClosed,
    retry,
    openCount,
    readers
  }
}

/** Adds a bounded foreground poll to group item reads only while a relayed server's drawer is open and settled. */
function useRelayedGroupItemReads(
  reads: BotGroupItemReads,
  visible: boolean,
  online: boolean,
  relayed: boolean,
  settledRef: RefObject<boolean>
): BotGroupItemReads {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!visible || !online || !relayed) {
      return
    }
    const timer = setInterval(() => {
      if (AppState.currentState === 'active' && settledRef.current) {
        setTick((count) => count + 1)
      }
    }, 10_000)
    return () => clearInterval(timer)
  }, [visible, online, relayed, settledRef])
  return useMemo(
    () =>
      tick === 0
        ? reads
        : { ...reads, all: reads.all + tick, asks: { ...reads.asks, all: reads.asks.all + tick } },
    [reads, tick]
  )
}

export type MobileBotGroupItemsRead = ReturnType<typeof useMobileBotGroupItems>
