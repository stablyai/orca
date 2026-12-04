// A bot's items as its Items tab shows them (every open one, closed ones by page), read from the bot's
// host and re-read when its items or workers change; and the owner's writes to them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { readBotHostItemsWatermark } from '@/lib/bot-catalog-snapshot'
import { readBotItemMarkSeq } from '@/lib/bot-item-mark-host-sync'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_LIMITS,
  type BotItem,
  type BotItemCommentSkill,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import { botItemsWhoseParams, type BotItemsWhose } from '../../../../../shared/bots/bot-chat-people'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import {
  loadBotItemsList,
  type BotItemsListCall
} from '../../../../../shared/bots/bot-items-list-load'
import type { BotChangeKind } from '../../../../../shared/bots/bot-change-scope'
import { botItemsNoticeParts } from '../../../../../shared/bots/bot-items-notice-parts'
import { BotReadMoreFailed } from '../../../../../shared/bots/bot-read-more-failed'
import { addBotReadAsk, botReadLoadAsk, type BotReadAsk } from '../bot-host-read-asks'
import {
  createBotHostRead,
  useBotHostRead,
  type BotHostRead,
  type BotHostReadState
} from '../use-bot-host-read'
import { useBotHostReadState } from '../use-bot-host-read-state'

export type BotItemsRead = BotItemsListRead

/** Work changes come in bursts, so reads start at most this often. */
const ITEMS_MIN_READ_GAP_MS = 500

const ITEMS_KINDS: readonly BotChangeKind[] = ['items', 'workers']

/** Bots whose last Items list stays after their tabs close. */
export const KEPT_ITEM_LISTS = 20

/** Rows need no description, done means or close note: the opened item reads its own. */
const SUMMARY = { summary: true }

/**
 * The most rows a whole answer may hold and still prove the host read its open items in one `store.list` call.
 * Proof, from the host's list handler as shipped before it kept its own watermark (main's `allOpenItems`, and the
 * same loop inline before #45990): the open loop asks for `listPageMax + 1` (101) and goes round again only when a
 * page returned all 101, after keeping the first 100. So a second call means at least 100 open records were read.
 * The answer is `views([...stillOpen, ...closedRows])` (older: `[...open, ...closedRows]`), one row per record,
 * where `stillOpen` drops only open records that are also in `closedRows`; so it holds at least as many rows as
 * open records read. A second call therefore means at least 100 rows; 99 or fewer means one call. Counting open
 * rows instead proves nothing: records moved or closed between calls can leave 100 or fewer open rows after two.
 */
export const SINGLE_CALL_ROWS_MAX = 99

/**
 * A whole open-set answer (no uids, no Closed-only page, no chat scope, the host's default whose) stamped with
 * the mark change count as it was sent, when one host call read all of its open items (`SINGLE_CALL_ROWS_MAX`)
 * and the host keeps no read cursor of its own below the oldest unread item (it would drop such marks itself);
 * else null. Only such an answer proves a mark's item gone.
 */
export function stampBotItemsOpenSet(
  answer: BotItemsRead,
  markSeqAtSend: number,
  hostId: BotRef['hostId']
): BotItemsRead {
  return {
    ...answer,
    openSetMarkSeq:
      answer.items.length <= SINGLE_CALL_ROWS_MAX && !readBotHostItemsWatermark(hostId)
        ? markSeqAtSend
        : null
  }
}

/** The list call for a bot (or some of its chats, or one person's), every read a summary. */
function listCall(
  bot: BotRef,
  chatIds: readonly string[] | null,
  whose: BotItemsWhose
): BotItemsListCall {
  return async (params) => {
    // Everyone's or one person's pick is not the default list the open set is told against.
    const whole = chatIds === null && whose === 'default' && Object.keys(params).length === 0
    const markSeqAtSend = readBotItemMarkSeq()
    const answer = await callBotRpc<BotItemsRead>(bot, 'bots.items.owner.list', {
      botId: bot.id,
      ...chatScope(chatIds),
      ...botItemsWhoseParams(whose),
      ...SUMMARY,
      ...params
    })
    return whole ? stampBotItemsOpenSet(answer, markSeqAtSend, bot.hostId) : answer
  }
}

const itemsRead: BotHostRead<BotItemsRead> = createBotHostRead<BotItemsRead>(
  'bots.items.owner.list',
  (result: BotItemsRead) => result,
  'Failed to read bot items:',
  ITEMS_KINDS,
  ITEMS_MIN_READ_GAP_MS,
  // Reopening shows the last list at once while it re-reads (a big bot's read takes seconds), for the
  // bots read most recently.
  KEPT_ITEM_LISTS,
  {
    partsOf: (scope, botId) => botItemsNoticeParts(scope, botId),
    maxParts: BOT_ITEM_LIMITS.listPageMax,
    // The first read after a reopen builds on the kept list, whose deeper pages missed the notices while
    // it was closed: it reads every loaded page again, not only once the first page moves.
    load: (bot, previous, ask, show, live, waiting) =>
      loadBotItemsList(listCall(bot, null, 'default'), previous, ask, {
        show,
        live,
        waiting,
        pageUnmoved: !itemsRead.landed(botRefKey(bot))
      })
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
  rereadHeld = true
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
  const read = useBotHostRead(itemsRead, bot, undefined, kinds, rereadHeld)
  return { read, ...useBotHostReadState(itemsRead, bot) }
}

/**
 * Whether `read` is the bot's list as of now, without subscribing: it is the one held, a read landed since its
 * surfaces opened, the latest read didn't fail, and none is due, running or deferred. A surface's report of it can
 * lag a frame behind the store; this can't.
 */
export function isBotItemsReadCurrent(bot: BotRef, read: BotItemsRead): boolean {
  const key = botRefKey(bot)
  return (
    itemsRead.snapshot(key) === read &&
    itemsRead.landed(key) &&
    !itemsRead.pending(key) &&
    !itemsRead.refreshFailed(key)
  )
}

/** The bot's items as an Items tab (or Activity) last read them, without subscribing; null until one has. */
export function botItemsLastRead(bot: BotRef): readonly BotItem[] | null {
  return itemsRead.snapshot(botRefKey(bot))?.items ?? null
}

/** The item as an Items tab last read it, without subscribing; null until one has. */
export function botItemLastRead(bot: BotRef, uid: string): BotItem | null {
  return itemsRead.snapshot(botRefKey(bot))?.items.find((item) => item.uid === uid) ?? null
}

/** The read's chat scope: one chat as `chatId`, which every host takes; several as `chatIds`, which a host
 *  before it ignores. Only a group's panel names several, and groups live on this computer's host. */
function chatScope(chatIds: readonly string[] | null): { chatId?: string; chatIds?: string[] } {
  return !chatIds ? {} : chatIds.length === 1 ? { chatId: chatIds[0] } : { chatIds: [...chatIds] }
}

/** The filter's chats, kept as long as they are the same chats: a new array of them reads nothing again. */
export function useStableBotItemChats(chatIds: readonly string[] | null): readonly string[] | null {
  // Session ids hold no line breaks.
  const key = chatIds ? chatIds.join('\n') : null
  return useMemo(() => (key === null ? null : key === '' ? [] : key.split('\n')), [key])
}

// Each scope's last list, so reopening a scoped tab (a shared bot's own items, say) shows it at once
// while it re-reads, as the bot's whole list does.
const keptScopedReads = new Map<string, BotItemsRead>()

function scopedReadKey(bot: BotRef, chats: readonly string[] | null, whose: BotItemsWhose): string {
  return JSON.stringify([botRefKey(bot), chats, whose])
}

function keepScopedRead(key: string, value: BotItemsRead): void {
  keptScopedReads.delete(key)
  keptScopedReads.set(key, value)
  for (const oldest of keptScopedReads.keys()) {
    if (keptScopedReads.size <= KEPT_ITEM_LISTS) {
      break
    }
    keptScopedReads.delete(oldest)
  }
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
  type Scoped = { chats: readonly string[] | null; whose: BotItemsWhose; value: BotItemsRead }
  const [read, setRead] = useState<Scoped | null>(null)
  // Keyed by scope, like `landed`: a failure is the scope's that failed, never the next pick's.
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [landedKey, setLandedKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const moreRef = useRef<() => Promise<BotItemsRead | null>>(async () => null)
  // The last read of this scope outlives a Retry, so it keeps its loaded Closed depth.
  const kept = useRef<Scoped | null>(null)
  useEffect(() => {
    if (chats === null && whose === 'default') {
      return
    }
    const call = listCall({ hostId, id }, chats, whose)
    const key = scopedReadKey({ hostId, id }, chats, whose)
    let live = true
    let last: BotItemsRead | null =
      kept.current?.chats === chats && kept.current.whose === whose
        ? kept.current.value
        : (keptScopedReads.get(key) ?? null)
    if (last) {
      setRead({ chats, whose, value: last })
    }
    let missed = false
    // One read out at a time; asks during it share one more after it, so the last to land is newest.
    let reading = false
    let waiting: BotReadAsk = null
    let more: ((value: BotItemsRead | null) => void)[] = []
    const start = (): void => {
      if (reading || (!waiting && more.length === 0)) {
        return
      }
      reading = true
      // After a failed read, what it missed is unknown: the next reads whole.
      const ask = botReadLoadAsk(waiting, more.length > 0, Boolean(last && !missed))
      const tell = more
      waiting = null
      more = []
      let landed: BotItemsRead | null = null
      const land = (value: BotItemsRead): void => {
        if (live && value !== last) {
          last = value
          kept.current = { chats, whose, value }
          keepScopedRead(key, value)
          setRead({ chats, whose, value })
        }
      }
      loadBotItemsList(call, last, ask, { show: land, live: () => live, pageUnmoved: true })
        .then((value) => {
          if (live) {
            landed = value
            land(value)
            setLandedKey(key)
            missed = false
            setFailedKey((failed) => (failed === key ? null : failed))
          }
        })
        .catch((error: unknown) => {
          console.warn('[bots] items: reading a chat’s items failed', error)
          // What a read with a failed Show more read stands; that ask fails (its caller says so).
          if (error instanceof BotReadMoreFailed) {
            if (live) {
              land(error.landed)
              missed = false
              setFailedKey((failed) => (failed === key ? null : failed))
            }
          } else if (ask.whole || ask.parts.length > 0) {
            missed = true
            if (live) {
              setFailedKey(key)
            }
          }
        })
        .finally(() => {
          tell.forEach((told) => told(landed))
          reading = false
          if (live) {
            start()
          }
        })
    }
    const load = (uids: readonly string[] | null): void => {
      waiting = addBotReadAsk(waiting, uids, BOT_ITEM_LIMITS.listPageMax)
      start()
    }
    moreRef.current = () =>
      new Promise((told) => {
        more.push(told)
        start()
      })
    load(null)
    const stop = onBotsChanged((_host, change) => load(botItemsNoticeParts(change, id)), hostId, {
      botId: id,
      kinds: ITEMS_KINDS
    })
    return () => {
      live = false
      stop()
      more.splice(0).forEach((told) => told(null))
    }
  }, [hostId, id, chats, whose, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  const readMore = useCallback(() => moreRef.current(), [])
  return {
    read: read && read.chats === chats && read.whose === whose ? read.value : null,
    failed: failedKey === scopedReadKey({ hostId, id }, chats, whose),
    landed: landedKey === scopedReadKey({ hostId, id }, chats, whose),
    retry,
    readMore
  }
}

export type BotItemShow = {
  item: BotItem
  events: BotItemEvent[]
  nextCursor?: string
  earlierCursor?: string
}

/** Events after `after`, or with `newest` the newest page (before `before`). */
export function showBotItem(
  bot: BotRef,
  uid: string,
  page: { after: string } | { newest: true; before?: string }
): Promise<BotItemShow> {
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
