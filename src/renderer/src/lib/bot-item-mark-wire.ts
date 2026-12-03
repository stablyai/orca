// What this window sends the bot's host for its queued edits of an item's mark, which is not always the stored mark.
import type { Bot } from '../../../shared/bot-types'
import {
  botItemActivityMarkKey,
  normalizeBotItemActivityMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import type { BotMarkSendOutcome } from './bot-item-mark-host-rpc'

type BotOnHost = Pick<Bot, 'id' | 'hostId'>
type WireMarks = Record<string, BotItemActivityMark | null>

/** A key's queued edit: the mark as stored, and whether an edit since its last send moved the clear. */
export type QueuedBotItemMark = { mark: BotItemActivityMark | null; clears: boolean }

/**
 * Per mark key, the furthest read this window's own edits made that the host hasn't shown yet. A key has one
 * only while an edit of it is queued or in flight (`settleOwnBotItemReads`), so it never outlives what it is for.
 */
const ownReads = new Map<string, number>()

/** The queued edit of a key from `previous` to `mark`, folded into the one already queued for it, if any. */
export function queuedBotItemMark(
  key: string,
  mark: BotItemActivityMark | null,
  previous: BotItemActivityMark | undefined,
  queued: QueuedBotItemMark | undefined
): QueuedBotItemMark {
  if (!mark) {
    ownReads.delete(key)
    return { mark, clears: false }
  }
  const seen = mark.seen ?? 0
  if (seen > (previous?.seen ?? 0)) {
    ownReads.set(key, Math.max(ownReads.get(key) ?? 0, seen))
  }
  const clears = (mark.cleared ?? 0) > (previous?.cleared ?? 0)
  return { mark, clears: clears || (queued?.clears ?? false) }
}

/**
 * Puts a failed send's edits back in a bot's queue, unless a newer edit of the item is already there; that one
 * then also goes out as a clear if the failed one cleared, so it carries no read the clear would not.
 */
export function requeueBotItemMarks(
  queue: Record<string, QueuedBotItemMark>,
  failed: Readonly<Record<string, QueuedBotItemMark>>
): void {
  for (const [uid, edit] of Object.entries(failed)) {
    const newer = queue[uid]
    if (newer === undefined) {
      queue[uid] = edit
    } else if (newer.mark !== null && edit.clears) {
      queue[uid] = { mark: newer.mark, clears: true }
    }
  }
}

/** The marks to send a bot's host for its queued edits, by uid (`wireBotItemMark`). */
export function wireBotItemMarks(
  bot: BotOnHost,
  queued: Readonly<Record<string, QueuedBotItemMark>>
): WireMarks {
  const wire: WireMarks = {}
  for (const [uid, edit] of Object.entries(queued)) {
    wire[uid] = wireBotItemMark(botItemActivityMarkKey(bot.hostId, bot.id, uid), edit)
  }
  return wire
}

/**
 * The mark to send for a queued edit, worked out as it goes out, not as queued: a read an earlier send has
 * since shown the host is not sent again. A write without an unread drops every stored
 * unread its read reaches, and the stored read may be one adopted from another device, from before it re-marked
 * the item unread. So an edit that clears sends no read past what it clears, except a read of this window's own
 * the host hasn't shown yet (one queued with it, or one whose send failed). The store keeps its read; the host
 * keeps the higher read either way, and the read sent stays at least the clear, so it never reads as a prune.
 */
function wireBotItemMark(
  key: string,
  { mark, clears }: QueuedBotItemMark
): BotItemActivityMark | null {
  const seen = mark?.seen ?? 0
  const cleared = mark?.cleared ?? 0
  if (!mark || !clears || cleared === 0 || seen <= cleared) {
    return mark
  }
  const sent = Math.max(cleared, Math.min(seen, ownReads.get(key) ?? 0))
  return sent === seen ? mark : { ...mark, seen: sent }
}

/**
 * A send of a bot's marks settled (any outcome, a failed one requeued first). Each key's own read ends once the
 * host has it (the read the send carried, or one its answer shows), or once no queued edit is left to carry it.
 * This holds for a key whose store value is still protected: a queued clear must not resend a read the host
 * already shows, which would drop an unread another device set since.
 */
export function settleOwnBotItemReads(
  bot: BotOnHost,
  wire: Readonly<WireMarks>,
  outcome: BotMarkSendOutcome,
  isQueued: (key: string) => boolean
): void {
  for (const [uid, sent] of Object.entries(wire)) {
    const key = botItemActivityMarkKey(bot.hostId, bot.id, uid)
    const own = ownReads.get(key)
    if (own === undefined) {
      continue
    }
    let landed = 0
    if (outcome.kind === 'answered') {
      const host = normalizeBotItemActivityMark(outcome.answer?.marks.get(uid))
      landed = Math.max(sent?.seen ?? 0, host?.seen ?? 0)
    }
    if (landed >= own || !isQueued(key)) {
      ownReads.delete(key)
    }
  }
}

/** Forgets the own reads of a bot's items whose queued edits were dropped unsent. */
export function dropOwnBotItemReads(bot: BotOnHost, uids: readonly string[]): void {
  for (const uid of uids) {
    ownReads.delete(botItemActivityMarkKey(bot.hostId, bot.id, uid))
  }
}

/** The keys with a read of this window's own the host hasn't shown, for tests. */
export function countOwnBotItemReads(): number {
  return ownReads.size
}

export function clearOwnBotItemReads(): void {
  ownReads.clear()
}
