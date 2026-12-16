import { useCallback, useEffect, useMemo, useRef } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import {
  botActivityRowChat,
  botNeedChat,
  botWorkerChatMap
} from '../../../../shared/bots/bot-group-items-scope'
import {
  botItemsByDispatch,
  botItemsClosedInTimeOrder,
  botItemsNeedingOwner
} from '../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { botActivityRowWaitsOnOwner, botNeedsYouCount } from '../../../../shared/bots/bot-now'
import { scopeBotActivityForStatus } from '../../../../shared/bots/bot-others-work'
import { botAutomationCardRows, botNextRun } from './bot-automation-card'
import type {
  BotItemsClosedPage,
  BotItemsShownList,
  BotItemsShownReadState
} from './items/use-bot-items-shown-list'
import type { StoppedForSignIn } from './BotNeedRow'
import { useBotActivity } from './use-bot-activity'
import { useBotChatTree } from './use-bot-chat-tree'
import type { BotHostReadState } from './use-bot-host-read'
import { useBotNeedsYouCount, useBotNow, type BotNeedView } from './use-bot-now'

export type ResolvedNeedChat = { chatId: string | null; chat: BotChatTreeChat | null }

const NO_NEEDS: readonly BotNeedView[] = []
const NO_NEED_CHATS: ReadonlyMap<string, ResolvedNeedChat> = new Map()
const NO_STOPPED: readonly StoppedForSignIn[] = []

export function useScopedMemberNow(
  bot: Bot,
  memberKey: string,
  chatIds: readonly string[] | null,
  readItems: readonly BotItem[] | undefined,
  list: Pick<BotItemsShownList, 'items' | 'staleDays'>,
  shownRead: BotItemsShownReadState,
  now: number
) {
  const { items: listItems, staleDays } = list
  const botNow = useBotNow(bot)
  const botNeedsYou = useBotNeedsYouCount(bot, botNow)
  const activity = useBotActivity(bot)
  const others = useBotOthersWorkScope(bot)
  const chatTree = useBotChatTree(bot)
  const { chats, retry: chatRetry } = chatTree
  const scoped = Boolean(chatIds && chatIds.length > 0)
  const chatReady = !scoped || chatTree.state === 'ready'
  const chatFailed =
    scoped && (chatTree.state === 'failed' || (chatTree.refreshFailed && !chatTree.landed))
  const itemsState: BotHostReadState =
    chatIds !== null && chatIds.length === 0
      ? 'ready'
      : shownRead.refreshFailed && !shownRead.landed
        ? 'failed'
        : shownRead.state
  const itemsFailed = itemsState === 'failed'
  const state: BotHostReadState =
    itemsFailed || chatFailed ? 'failed' : !chatReady ? 'loading' : itemsState
  const { retry: itemsRetry } = shownRead
  const retry = useCallback(() => {
    void (itemsFailed && itemsRetry())
    void (chatFailed && chatRetry())
  }, [itemsFailed, itemsRetry, chatFailed, chatRetry])
  const nextAt = botNextRun(botAutomationCardRows(bot, activity, now))?.nextAt ?? null
  const computed = useMemo(() => {
    const byDispatch = botItemsByDispatch(readItems ?? [])
    const workers = botWorkerChatMap(chats)
    const chatById = new Map(chats.map((c) => [c.chatId, c]))
    const lookup = {
      homeChatId: bot.chatSessionId ?? null,
      itemOf: (id: string) => byDispatch.get(id) ?? null,
      workerChatOf: (k: string) => workers.get(k)?.chatId ?? null
    }
    const matches = (c: string | null) => chatIds === null || (c !== null && chatIds.includes(c))
    const needChats = new Map<string, ResolvedNeedChat>()
    const needs: BotNeedView[] = []
    for (const n of botNow.needs) {
      const chatId = botNeedChat(n, lookup)
      if (matches(chatId)) {
        const key = `${memberKey}:${n.key}`
        needs.push({ ...n, key })
        needChats.set(key, { chatId, chat: chatId ? (chatById.get(chatId) ?? null) : null })
      }
    }
    const stoppedForSignIn =
      chatIds || botNow.stoppedForSignIn.length === 0
        ? NO_STOPPED
        : botNow.stoppedForSignIn.map((r) => ({
            ...r,
            key: `${memberKey}:${r.key}`,
            hostId: bot.hostId
          }))
    const own =
      chatIds && chatIds.length > 0 ? scopeBotActivityForStatus(activity, others, bot.hostId) : null
    const allChats = chatIds === null
    return {
      needs: needs.length === 0 ? NO_NEEDS : needs,
      needChats: needChats.size === 0 ? NO_NEED_CHATS : needChats,
      stoppedForSignIn,
      needsYou: own
        ? botNeedsYouCount(
            botNow.ownNeeds.filter((n) => matches(botNeedChat(n, lookup))).length,
            botItemsNeedingOwner(listItems, staleDays, now)
          )
        : allChats
          ? botNeedsYou
          : 0,
      working: own
        ? [...own.workers, ...own.inProgress].filter(
            (r) => !botActivityRowWaitsOnOwner(r.dot) && matches(botActivityRowChat(r, lookup))
          ).length
        : allChats
          ? botNow.working
          : 0
    }
  }, [
    bot,
    memberKey,
    chatIds,
    readItems,
    listItems,
    staleDays,
    now,
    botNow,
    botNeedsYou,
    activity,
    others,
    chats
  ])
  const { needs, needChats, stoppedForSignIn, needsYou, working } = computed
  return useMemo(
    () => ({
      needs,
      needChats,
      stoppedForSignIn,
      needsYou,
      working,
      nextAt,
      chatReady,
      state,
      retry
    }),
    [needs, needChats, stoppedForSignIn, needsYou, working, nextAt, chatReady, state, retry]
  )
}

type GroupClosedMemberRead = {
  bot: Bot
  list: Pick<BotItemsShownList, 'closedEndAt' | 'closedEnded' | 'items' | 'loadMoreClosed'>
}

export function useGroupPagedClosedItems<T extends GroupClosedMemberRead>(
  shownReads: readonly T[],
  members: readonly Bot[],
  botByUid: ReadonlyMap<string, Bot>,
  memberClosed: (read: T) => { closed: BotItem[]; more: boolean; endAt: number | null }
): {
  loadMoreClosed: (() => Promise<BotItemsClosedPage>) | null
  botOfUid: (uid: string) => Bot | null
} {
  // Whose each paged item is, before its member's read reports it: pruned once incorporated into botByUid.
  const pagedOwners = useRef(new Map<string, Bot>())
  const memberKeys = useMemo(() => new Set(members.map(botRefKey)), [members])
  const memberKeysRef = useRef(memberKeys)
  const loadMoreClosed = useMemo(() => {
    if (!shownReads.some((read) => read.list.loadMoreClosed)) {
      return null
    }
    return async (): Promise<BotItemsClosedPage> => {
      const settled = await Promise.allSettled(
        shownReads.map(async (read) => {
          const closed = memberClosed(read)
          if (!read.list.loadMoreClosed) {
            return { ...closed, bot: read.bot, fetched: null }
          }
          const page = await read.list.loadMoreClosed()
          return {
            closed: [...closed.closed, ...page.items],
            more: page.more,
            endAt: null,
            bot: read.bot,
            fetched: page.items
          }
        })
      )
      // Fail if any still-present member failed (without committing partial ownership); ignore departed members.
      const activePages: {
        closed: BotItem[]
        more: boolean
        endAt: number | null
        bot: Bot
        fetched: readonly BotItem[] | null
      }[] = []
      for (let i = 0; i < settled.length; i += 1) {
        const read = shownReads[i]!
        const outcome = settled[i]!
        if (!memberKeysRef.current.has(botRefKey(read.bot))) {
          continue
        }
        if (outcome.status === 'rejected') {
          throw outcome.reason
        }
        activePages.push(outcome.value)
      }
      for (const page of activePages) {
        page.fetched?.forEach((item) => pagedOwners.current.set(item.uid, page.bot))
      }
      return {
        items: botItemsClosedInTimeOrder(activePages),
        more: activePages.some((member) => member.more)
      }
    }
  }, [shownReads, memberClosed])
  useEffect(() => {
    memberKeysRef.current = memberKeys
    for (const [uid, owner] of pagedOwners.current) {
      if (botByUid.has(uid) || !memberKeys.has(botRefKey(owner))) {
        pagedOwners.current.delete(uid)
      }
    }
  }, [botByUid, memberKeys])
  useEffect(() => {
    const owners = pagedOwners.current
    return () => {
      memberKeysRef.current = new Set()
      owners.clear()
    }
  }, [])
  return {
    loadMoreClosed,
    botOfUid: (uid) => {
      const paged = pagedOwners.current.get(uid)
      return botByUid.get(uid) ?? (paged && memberKeys.has(botRefKey(paged)) ? paged : null)
    }
  }
}
