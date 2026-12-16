// The Items list as the filter shows it: the bot's read (or one chat's), Closed as deep as loaded,
// filtered and grouped. Read above the list/item switch, so an open item walks the same list and Back finds it.
import { useLayoutEffect, useMemo } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemStaleDays,
  filterBotItems,
  groupBotItems,
  type BotItemFilter,
  type BotItemGroups
} from '../../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace } from '../../../../../shared/bots/bot-item-merge'
import type { BotItemsWhose } from '../../../../../shared/bots/bot-chat-people'
import type { BotHostReadState } from '../use-bot-host-read'
import { scopedBotItemsReadKey } from './bot-items-kept-cache'
import {
  botItemsReadSnapshot,
  readMoreBotItems,
  useBotChatItems,
  type BotItemsRead
} from './use-bot-items'
import {
  createClosedPages,
  NO_CLOSED_READER,
  type BotItemsClosedPage,
  type ClosedSource,
  type ClosedStep
} from './bot-items-closed-pages'

export type { BotItemsClosedPage }

const NONE: readonly BotItem[] = []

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
  loadMoreClosed: ((step?: ClosedStep) => Promise<BotItemsClosedPage>) | null
  closedSources: readonly ClosedSource[]
  closedReader: Pick<ReturnType<typeof createClosedPages>, 'live' | 'snapshot' | 'view'> & {
    filter: BotItemFilter
  }
  now: number
  /** Older pages requested but not yet in this displayed list. */
  pendingClosed: () => readonly Promise<BotItemsClosedPage>[]
  /** Every Closed item this list counts is loaded. */
  closedEnded: boolean
  /** The host's last loaded Closed position, while more pages remain. */
  closedEnd: ReturnType<typeof botItemCursorPlace>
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
  scopeKey: string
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
  const scopeKey = scopedBotItemsReadKey(bot, filter.chatIds, whose)
  return { read: scoped ? chatRead.read : botRead, scoped, chatRead, scopeKey }
}

/** That read filtered and grouped, Closed as deep as loaded. */
export function useBotItemsShownGroups(
  bot: Bot,
  { read, scoped: filtered, chatRead, scopeKey }: BotItemsShownRead,
  filter: BotItemFilter,
  now: number,
  seenEventId: string,
  state?: BotItemsShownReadState
): BotItemsShownList {
  const items = read?.items ?? NONE
  const cursor = read?.nextClosedCursor ?? null
  const { hostId, id } = bot
  const { readMore, snapshot, live } = chatRead
  const { needsYou } = filter
  const closedEnd = useMemo(
    () => (needsYou ? null : botItemCursorPlace(cursor)),
    [needsYou, cursor]
  )
  const pages = useMemo(
    () =>
      createClosedPages(
        needsYou
          ? NO_CLOSED_READER
          : filtered
            ? { readMore, snapshot, live }
            : {
                readMore: () => readMoreBotItems({ hostId, id }),
                snapshot: () => botItemsReadSnapshot({ hostId, id })
              }
      ),
    [needsYou, filtered, readMore, snapshot, live, hostId, id]
  )
  useLayoutEffect(() => pages.mount(), [pages])
  const landed = state?.landed ?? (filtered ? chatRead.landed : !!read)
  const retry = state
    ? state.refreshFailed || state.state === 'failed'
      ? state.retry
      : undefined
    : chatRead.failed
      ? chatRead.retry
      : undefined
  const memberKey = botRefKey(bot)
  const closedSources = useMemo(
    () => [{ key: scopeKey, memberKey, read, seenEventId, landed, retry }],
    [scopeKey, memberKey, read, seenEventId, landed, retry]
  )
  const { pendingClosed, loadMore } = useMemo(
    () => pages.view({ key: scopeKey, read }),
    [pages, scopeKey, read]
  )
  const closedReader = useMemo(() => ({ ...pages, filter }), [pages, filter])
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
    closedSources,
    closedReader,
    now,
    loadMoreClosed: filter.needsYou || !cursor ? null : loadMore,
    pendingClosed,
    closedEnded: filter.needsYou || (read !== null && !cursor),
    closedEnd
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
