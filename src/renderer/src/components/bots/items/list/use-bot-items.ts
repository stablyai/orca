// A bot's items as its Items tab shows them (every open one, closed ones by page), read from the bot's
// host and re-read when its items or workers change; and the owner's writes to them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { createBotReadRetry } from '@/lib/bots/hosts/bot-read-retry'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  BOT_ITEM_LIMITS,
  type BotItem,
  type BotItemCommentSkill
} from '#shared/bots/items/bot-items'
import { botItemsWhoseParams, type BotItemsWhose } from '#shared/bots/chats/bot-chat-people'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { loadBotItemsList, type BotItemsListCall } from '#shared/bots/items/bot-items-list-load'
import type { BotChangeKind, BotChangeScope } from '#shared/bots/core/bot-change-scope'
import { botItemsNoticeParts } from '#shared/bots/items/bot-items-notice-parts'
import { BotReadMoreFailed } from '#shared/bots/core/bot-read-more-failed'
import { addBotReadAsk, botReadLoadAsk, type BotReadAsk } from '../../hosts/bot-host-read-asks'
import {
  documentHidden,
  onBotDocumentVisibilityChange,
  onBotSystemResumed,
  onBotWindowFocus
} from '@/lib/bots/hosts/bot-visibility-listener'
import {
  createBotHostRead,
  useBotHostRead,
  type BotHostRead,
  type BotHostReadState
} from '../../hosts/use-bot-host-read'
import { useBotHostReadPending, useBotHostReadState } from '../../hosts/use-bot-host-read-state'
import {
  acquireActiveScopedBotItemsRead,
  compactBotItemsForKeep,
  EMPTY_SCOPED_BOT_ITEMS_READ,
  KEPT_COMPACT_ITEM_LISTS,
  KEPT_ITEM_LISTS,
  scopedBotItemsReadKey
} from './bot-items-kept-cache'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export type BotItemsRead = BotItemsListRead

/** Work changes come in bursts, so reads start at most this often. */
const ITEMS_MIN_READ_GAP_MS = 500
const ITEMS_REVALIDATE_ON_RETURN_MS = 30_000

function pauseWhenHidden(canPause: boolean, defer: () => void) {
  return () => {
    if (!canPause || !documentHidden()) {
      return false
    }
    defer()
    return true
  }
}

const ITEMS_KINDS: readonly BotChangeKind[] = ['items', 'workers']

/** Rows need no description, done means or close note: the opened item reads its own. */
const SUMMARY = { summary: true }
const noMoreItems = async (): Promise<BotItemsRead | null> => null

/** The list call for a bot (or some of its chats, or one person's), every read a summary. */
function listCall(
  bot: BotRef,
  chatIds: readonly string[] | null,
  whose: BotItemsWhose,
  background: boolean
): BotItemsListCall {
  return (params) =>
    callBotRpc(
      bot,
      'bots.items.owner.list',
      {
        botId: bot.id,
        ...chatScope(chatIds),
        ...botItemsWhoseParams(whose),
        ...SUMMARY,
        ...params
      },
      background ? { background: true } : undefined
    )
}

const itemsRead: BotHostRead<BotItemsRead> = createBotHostRead(
  'bots.items.owner.list',
  (result: BotItemsRead) => result,
  'Failed to read bot items:',
  ITEMS_KINDS,
  ITEMS_MIN_READ_GAP_MS,
  // Reopening shows the last list at once while it re-reads (a big bot's read takes seconds), for the
  // bots read most recently.
  KEPT_ITEM_LISTS,
  {
    retryRefresh: 'items',
    partsOf: (scope, botId) => botItemsNoticeParts(scope, botId),
    maxParts: BOT_ITEM_LIMITS.listPageMax,
    // The first read after a reopen builds on the kept list, whose deeper pages missed the notices while
    // it was closed: it reads every loaded page again, not only once the first page moves.
    load: (bot, previous, ask, show, live, waiting) =>
      loadBotItemsList(listCall(bot, null, 'default', ask.background), previous, ask, {
        show,
        live,
        waiting,
        pause: pauseWhenHidden(ask.whole ? ask.background && !ask.pageUnmoved : !ask.more, () =>
          itemsRead.noteMissed(bot, null)
        ),
        pageUnmoved: ask.pageUnmoved
      }),
    compactForKeep: compactBotItemsForKeep,
    compactKeepLimit: KEPT_COMPACT_ITEM_LISTS
  }
)

/** The bot's next Closed page, read in turn with its list's other reads; the list as it lands. */
export function readMoreBotItems(bot: BotRef): Promise<BotItemsRead | null> {
  return itemsRead.requestMore(bot)
}

export function useBotItems(
  bot: Bot | null,
  kinds?: readonly BotChangeKind[],
  /** See `useBotHostRead`. */
  rereadHeld = true,
  shown = true
): {
  read: BotItemsRead | null
  state: BotHostReadState
  /** The latest re-read failed; `read` is the last good one. */
  refreshFailed: boolean
  /** A read landed since this tab opened; until then `read` may be the bot's kept list. */
  landed: boolean
  /** A re-read is due, running, or deferred while hidden: `read` may be behind. */
  pending: boolean
  retry: () => void
} {
  const read = useBotHostRead(
    itemsRead,
    bot,
    undefined,
    kinds,
    rereadHeld,
    shown ? ITEMS_REVALIDATE_ON_RETURN_MS : undefined
  )
  const pending = useBotHostReadPending(itemsRead, bot)
  return { read, ...useBotHostReadState(itemsRead, bot), pending }
}

/** The bot's items as an Items tab (or Activity) last read them, without subscribing; null until one has. */
export function botItemsLastRead(bot: BotRef): readonly BotItem[] | null {
  return itemsRead.snapshot(botRefKey(bot))?.items ?? null
}

/** The item as an Items tab last read it, without subscribing; null until one has. */
export function botItemLastRead(bot: BotRef, uid: string): BotItem | null {
  return itemsRead.snapshot(botRefKey(bot))?.items.find((item) => item.uid === uid) ?? null
}

/** Whether an open Items tab has landed a full items read for this bot, without subscribing. */
export function isBotItemsReadLanded(bot: BotRef): boolean {
  return itemsRead.landed(botRefKey(bot))
}

/** The read's chat scope: one chat as `chatId`, which every host takes; several as `chatIds`, which a host
 *  before it ignores. Only a group's panel names several, and groups live on this computer's host. */
function chatScope(chatIds: readonly string[] | null): { chatId?: string; chatIds?: string[] } {
  return !chatIds ? {} : chatIds.length === 1 ? { chatId: chatIds[0] } : { chatIds: [...chatIds] }
}

/** The filter's chats, kept as long as they are the same chats: a new array of them reads nothing again. */
function useStableBotItemChats(chatIds: readonly string[] | null): readonly string[] | null {
  // Session ids hold no line breaks.
  const key = chatIds ? chatIds.join('\n') : null
  return useMemo(() => (key === null ? null : key === '' ? [] : key.split('\n')), [key])
}

/** These chats' items, or one person's, while the filter shows them, with their own counts and Closed
 *  pages; re-read on change, one read at a time. */
export function useBotChatItems(
  bot: BotRef,
  chatIds: readonly string[] | null,
  whose: BotItemsWhose = 'default'
): {
  read: BotItemsRead | null
  failed: boolean
  /** A read of this scope landed since it was asked for here; until then `read` may be a kept list. */
  landed: boolean
  retry: () => void
  /** Their next Closed page; the list as it lands, or null when that read failed. */
  readMore: () => Promise<BotItemsRead | null>
} {
  const { hostId, id } = bot
  const chats = useStableBotItemChats(chatIds)
  const scopeKey = scopedBotItemsReadKey({ hostId, id }, chats, whose)
  type Scoped = { key: string; value: BotItemsRead; readMore: () => Promise<BotItemsRead | null> }
  const [read, setRead] = useState<Scoped | null>(null)
  // Keyed by scope, like `landed`: a failure is the scope's that failed, never the next pick's.
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [landedKey, setLandedKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The last read of this exact full scope outlives a Retry, so it keeps its loaded Closed depth.
  const kept = useRef<Scoped | null>(null)
  useEffect(() => {
    if ((chats === null && whose === 'default') || chats?.length === 0) {
      kept.current = null
      setRead(null)
      setFailedKey(null)
      setLandedKey(null)
      return
    }
    const remote = hostId !== LOCAL_EXECUTION_HOST_ID
    const key = scopeKey
    let live = true
    const refreshRetry = createBotReadRetry(hostId, 'items')
    const scopeLease = acquireActiveScopedBotItemsRead(
      botRefKey({ hostId, id }),
      key,
      kept.current?.key === key ? kept.current.value : null
    )
    let last: BotItemsRead | null = scopeLease.initial
    setFailedKey((failed) => (failed === key ? failed : null))
    setLandedKey((landed) => (landed === key ? landed : null))
    let missed = false
    let deferred: BotReadAsk = null
    let passive = false
    let lastLandedAt = 0
    // One read out at a time; asks during it share one more after it, so the last to land is newest.
    let reading = false
    let waiting: BotReadAsk = null
    let more: ((value: BotItemsRead | null) => void)[] = []
    const inFlightMore = new Set<(value: BotItemsRead | null) => void>()
    const start = (): Promise<void> | undefined => {
      if (reading || (!waiting && more.length === 0)) {
        return undefined
      }
      if (missed && waiting && !more.length && documentHidden()) {
        deferred = 'whole'
        waiting = null
        return undefined
      }
      reading = true
      // After a failed read, what it missed is unknown: the next reads whole.
      const ask = botReadLoadAsk(waiting, more.length > 0, Boolean(last && !missed))
      const staleCheck = waiting === 'background' && !ask.more && !missed && lastLandedAt > 0
      const background = ask.background || (passive && !ask.more)
      passive = false
      const tell = more
      waiting = null
      more = []
      for (const waiter of tell) {
        inFlightMore.add(waiter)
      }
      let landed: BotItemsRead | null = null
      const land = (value: BotItemsRead): void => {
        if (live && value !== last) {
          last = value
          kept.current = { key, value, readMore }
          scopeLease.update(value)
          setRead(kept.current)
        }
      }
      const call = listCall({ hostId, id }, chats, whose, background)
      return loadBotItemsList(call, last, ask, {
        show: land,
        live: () => live,
        pageUnmoved: !staleCheck,
        pause: pauseWhenHidden(!ask.more && (!ask.whole || staleCheck), () => {
          deferred = 'whole'
        })
      })
        .then((value) => {
          if (live) {
            landed = value
            land(value)
            refreshRetry.reset()
            if (ask.whole) {
              lastLandedAt = Date.now()
            }
            setLandedKey(key)
            missed = false
            setFailedKey((failed) => (failed === key ? null : failed))
          }
        })
        .catch((error: unknown) => {
          console.warn('[bots] items: reading a chat’s items failed', error)
          if (!live) {
            return
          }
          // A failed Show more still leaves the successful refresh in place.
          if (error instanceof BotReadMoreFailed) {
            land(error.landed)
            refreshRetry.reset()
            if (ask.whole) {
              lastLandedAt = Date.now()
            }
            setLandedKey(key)
            missed = false
            setFailedKey((failed) => (failed === key ? null : failed))
          } else if (ask.whole || ask.parts.length > 0) {
            missed = true
            setFailedKey(key)
            if (last) {
              refreshRetry.schedule(error, retryFailed)
            }
          }
        })
        .finally(() => {
          for (const told of tell) {
            if (inFlightMore.delete(told)) {
              told(landed)
            }
          }
          reading = false
          if (live) {
            void start()
          }
        })
    }
    const retryFailed = (): Promise<void> | undefined => {
      if (reading) {
        return undefined
      }
      waiting = addBotReadAsk(waiting, 'background', BOT_ITEM_LIMITS.listPageMax)
      return start()
    }
    const load = (uids: readonly string[] | null | 'background'): void => {
      refreshRetry.reset()
      waiting = addBotReadAsk(waiting, uids, BOT_ITEM_LIMITS.listPageMax)
      void start()
    }
    const readMore = (): Promise<BotItemsRead | null> => {
      if (!live) {
        return noMoreItems()
      }
      return new Promise((told) => {
        more.push(told)
        void start()
      })
    }
    kept.current = last ? { key, value: last, readMore } : null
    setRead(kept.current)
    load(null)
    const onChanged = (_host: unknown, change?: BotChangeScope): void => {
      const parts = botItemsNoticeParts(change, id)
      if (documentHidden()) {
        deferred = addBotReadAsk(deferred, parts, BOT_ITEM_LIMITS.listPageMax)
      } else {
        load(parts)
      }
    }
    const stop = onBotsChanged(onChanged, hostId, { botId: id, kinds: ITEMS_KINDS })
    const onReturn = (): void => {
      if (!live || document.visibilityState !== 'visible') {
        return
      }
      const age = Date.now() - lastLandedAt
      if (deferred) {
        passive = true
        const parts = deferred instanceof Set ? [...deferred] : null
        deferred = null
        load(parts)
      } else if (
        remote &&
        readBotHostState(hostId) === 'live' &&
        !reading &&
        !waiting &&
        (missed || age < 0 || age >= ITEMS_REVALIDATE_ON_RETURN_MS)
      ) {
        load('background')
      }
    }
    const stopVisibility = onBotDocumentVisibilityChange(onReturn)
    const stopFocus = remote ? onBotWindowFocus(onReturn) : undefined
    const stopResume = remote ? onBotSystemResumed(onReturn) : undefined
    return () => {
      live = false
      refreshRetry.reset()
      stop()
      stopVisibility()
      stopFocus?.()
      stopResume?.()
      const inflight = [...inFlightMore]
      inFlightMore.clear()
      inflight.forEach((told) => told(null))
      more.splice(0).forEach((told) => told(null))
      scopeLease.release(last)
    }
  }, [hostId, id, chats, whose, scopeKey, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  const empty = chats?.length === 0
  const current = read?.key === scopeKey ? read : null
  return {
    read: empty ? EMPTY_SCOPED_BOT_ITEMS_READ : (current?.value ?? null),
    failed: !empty && failedKey === scopeKey,
    landed: empty || landedKey === scopeKey,
    retry,
    readMore: current?.readMore ?? noMoreItems
  }
}

type BotItemShowReply = RpcResultByMethod['bots.items.owner.show']

/** What a call without `eventsOnly` gets. */
export type BotItemShow = Extract<BotItemShowReply, { item: object }>
type BotItemShowEvents = Exclude<BotItemShowReply, BotItemShow>

type BotItemShowPage =
  | { after: string; eventsOnly?: boolean }
  | { newest: true; before?: string; eventsOnly?: boolean }

/** Events after `after`, or with `newest` the newest page (before `before`). */
export function showBotItem(
  bot: BotRef,
  uid: string,
  page: BotItemShowPage & { eventsOnly?: false }
): Promise<BotItemShow>
export function showBotItem(
  bot: BotRef,
  uid: string,
  page: BotItemShowPage & { eventsOnly: true }
): Promise<BotItemShowEvents>
export function showBotItem(
  bot: BotRef,
  uid: string,
  page: BotItemShowPage
): Promise<BotItemShowReply> {
  return callBotRpc(bot, 'bots.items.owner.show', { botId: bot.id, item: uid, ...page })
}

/** `images`: chat-attachment paths on the bot's host; files ride in `text` as `@path`. `requestId`:
 *  this comment's id, so a resend returns the comment already made; only for a host that takes it. */
export function commentOnBotItem(
  bot: BotRef,
  uid: string,
  text: string,
  images: readonly string[] = [],
  requestId?: string,
  questionId?: string,
  plain = false,
  skills: readonly BotItemCommentSkill[] = [],
  skipped: readonly number[] = []
): Promise<unknown> {
  return callBotRpc(bot, 'bots.items.owner.comment', {
    botId: bot.id,
    item: uid,
    text,
    // An older host refuses these fields, so a comment without them leaves them off.
    ...(images.length > 0 ? { images } : {}),
    ...(requestId ? { requestId } : {}),
    ...(questionId ? { questionId } : {}),
    ...(plain ? { plain } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(skipped.length > 0 ? { skipped } : {})
  })
}

export { botItemsByBot, setBotItemsStatus, snoozeBotItems } from './bot-item-bulk-writes'
