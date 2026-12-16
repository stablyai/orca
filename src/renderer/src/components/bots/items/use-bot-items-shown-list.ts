// The Items list as the filter shows it: the bot's read (or one chat's), Closed as deep as loaded,
// filtered and grouped. Read above the list/item switch, so an open item walks the same list and Back finds it.
import { translate } from '@/i18n/i18n'
import { useCallback, useLayoutEffect, useMemo } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemStaleDays,
  filterBotItems,
  groupBotItems,
  type BotItemFilter,
  type BotItemGroups
} from '../../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace, botItemReaches } from '../../../../../shared/bots/bot-item-merge'
import type { BotItemsWhose } from '../../../../../shared/bots/bot-chat-people'
import type { BotHostReadState } from '../use-bot-host-read'
import { scopedBotItemsReadKey } from './bot-items-kept-cache'
import { readMoreBotItems, useBotChatItems, type BotItemsRead } from './use-bot-items'

/** One Show more: the Closed items it loaded, and whether more remain. */
export type BotItemsClosedPage = { items: readonly BotItem[]; more: boolean }

const NONE: readonly BotItem[] = []

const isClosed = (item: BotItem): boolean => item.status === 'done' || item.status === 'canceled'

export type BotItemsShownList = {
  /** The bot's read, or the filtered chats' or person's; null while that first read is out. */
  read: BotItemsRead | null
  /** `read` is the chats' or person's own, not the bot's. */
  scoped: boolean
  chatRead: ReturnType<typeof useBotChatItems>
  /** Every loaded item, before the filter. */
  items: readonly BotItem[]
  shown: readonly BotItem[]
  groups: BotItemGroups
  staleDays: number | null
  /** Closed items in this list on the host, loaded or not. */
  closedTotal: number
  /** Reads the next Closed page; null when there is none or Closed isn't in this list. */
  loadMoreClosed: (() => Promise<BotItemsClosedPage>) | null
  /** Older pages requested but not yet in this displayed list. */
  pendingClosed: () => readonly Promise<BotItemsClosedPage>[]
  /** Every Closed item this list counts is loaded. */
  closedEnded: boolean
  /** The last activity of the loaded Closed end, while more pages remain. */
  closedEndAt?: number | null
}

export function useBotItemsShownList(
  bot: Bot,
  botRead: BotItemsRead | null,
  filter: BotItemFilter,
  now: number,
  seenEventId: string,
  /** Whose items it shows; `default`: the caller's own default list. */
  whose: BotItemsWhose = 'default'
): BotItemsShownList {
  const shownRead = useBotItemsShownRead(bot, botRead, filter, whose)
  return useBotItemsShownGroups(bot, shownRead, filter, now, seenEventId)
}

/** The read a list shows: the bot's, or its chats' or person's own. */
export type BotItemsShownRead = Pick<BotItemsShownList, 'read' | 'scoped' | 'chatRead'> & {
  scopeKey: string | null
}

export function useBotItemsShownRead(
  bot: Bot,
  botRead: BotItemsRead | null,
  filter: BotItemFilter,
  whose: BotItemsWhose = 'default'
): BotItemsShownRead {
  // Some chats or one person shown: their own read, so counts and Closed pages are theirs.
  const chatRead = useBotChatItems(bot, filter.chatIds, whose)
  const scoped = filter.chatIds !== null || whose !== 'default'
  const scopeKey = scoped ? scopedBotItemsReadKey(bot, filter.chatIds, whose) : null
  return { read: scoped ? chatRead.read : botRead, scoped, chatRead, scopeKey }
}

function cursorBefore(cursor: string | null, next: string | null): boolean {
  if (!cursor || cursor === next) {
    return false
  }
  const from = botItemCursorPlace(cursor)
  const to = botItemCursorPlace(next)
  return !from || !to || from.at > to.at || (from.at === to.at && from.number > to.number)
}

type ClosedRequest = { page?: Promise<BotItemsClosedPage>; delivered?: string | null }
type ClosedView = { cursor: string | null; request?: ClosedRequest }
type ClosedScope = { readMore: () => Promise<BotItemsRead | null>; latest?: ClosedView }

function pendingRequest({ cursor, request }: ClosedView): ClosedRequest | undefined {
  return request?.delivered === undefined || cursorBefore(cursor, request.delivered)
    ? request
    : undefined
}

function closedPageAfter(cursor: string | null, scope: ClosedScope) {
  const view: ClosedView = { cursor }
  const load = async (
    request: ClosedRequest,
    items: readonly BotItem[]
  ): Promise<BotItemsClosedPage> => {
    const before = new Set(items.map((item) => item.uid))
    const end = botItemCursorPlace(cursor)
    const after = await scope.readMore()
    if (!after) {
      throw new Error(
        translate('bots.items.readMoreClosedFailed', 'Reading more Closed items failed')
      )
    }
    // The page: rows below the old end. One closed meanwhile lands at the top, not in the page.
    const rows = after.items.filter(
      (item) => isClosed(item) && !before.has(item.uid) && (!end || !botItemReaches(item, end))
    )
    const next = after.nextClosedCursor ?? null
    if (rows.length && cursorBefore(cursor, next)) {
      request.delivered = next
    } else {
      request.page = undefined
    }
    return { items: rows, more: Boolean(next) }
  }
  return {
    // Only carry forward pages the previous view still needed. A group can still show that view.
    display: () => {
      view.request = scope.latest && pendingRequest(scope.latest)
      scope.latest = view
    },
    pendingClosed: () => {
      const page = pendingRequest(view)?.page
      return page ? [page] : []
    },
    loadMore: (items: readonly BotItem[]) => {
      const page = pendingRequest(view)?.page
      if (page) {
        return page
      }
      const request: ClosedRequest = {}
      view.request = request
      if (scope.latest) {
        scope.latest.request = request
      }
      request.page = load(request, items).catch((error: unknown) => {
        request.page = undefined
        throw error
      })
      return request.page
    }
  }
}

/** That read filtered and grouped, Closed as deep as loaded. */
export function useBotItemsShownGroups(
  bot: Bot,
  { read, scoped: filtered, chatRead, scopeKey }: BotItemsShownRead,
  filter: BotItemFilter,
  now: number,
  seenEventId: string
): BotItemsShownList {
  const items = read?.items ?? NONE
  const cursor = read?.nextClosedCursor ?? null
  const { hostId, id } = bot
  const chatMore = chatRead.readMore
  const scope = useMemo<ClosedScope>(
    () => ({ readMore: scopeKey ? chatMore : () => readMoreBotItems({ hostId, id }) }),
    [scopeKey, chatMore, hostId, id]
  )
  const { display, pendingClosed, loadMore } = useMemo(
    () => closedPageAfter(cursor, scope),
    [cursor, scope]
  )
  useLayoutEffect(display, [display])
  const loadMoreClosed = useCallback(() => loadMore(items), [loadMore, items])
  const staleDays = botItemStaleDays(bot.itemsStale)
  const shown = useMemo(() => filterBotItems(items, filter), [items, filter])
  const groups = useMemo(
    () => groupBotItems(shown, staleDays, now, seenEventId),
    [shown, staleDays, now, seenEventId]
  )
  return {
    read,
    scoped: filtered,
    chatRead,
    items,
    shown,
    groups,
    staleDays,
    closedTotal:
      filter.needsYou || !read
        ? groups.closed.length
        : (read.counts.done ?? 0) + (read.counts.canceled ?? 0),
    loadMoreClosed: filter.needsYou || !cursor ? null : loadMoreClosed,
    pendingClosed,
    closedEnded: filter.needsYou || (read !== null && !cursor),
    closedEndAt: filter.needsYou ? null : (botItemCursorPlace(cursor)?.at ?? null)
  }
}

/** How the list's own read stands, as the panel says it: the bot's read, or the scoped one's. */
export type BotItemsShownReadState = {
  state: BotHostReadState
  /** The latest re-read failed; the list shows the last good one. */
  refreshFailed: boolean
  /** A read of it landed since the tab opened; until then `read` may be a kept list. */
  landed: boolean
  retry: () => void
}

export function botItemsShownReadState(
  list: Pick<BotItemsShownList, 'scoped' | 'read'> & {
    chatRead: Pick<BotItemsShownList['chatRead'], 'failed' | 'retry' | 'landed'>
  },
  bot: BotItemsShownReadState
): BotItemsShownReadState {
  if (!list.scoped) {
    return bot
  }
  const { failed, retry, landed } = list.chatRead
  return {
    landed,
    state: list.read ? 'ready' : failed ? 'failed' : 'loading',
    refreshFailed: failed && list.read !== null,
    retry
  }
}
