// The newest item event each bot's owner has seen: the host's `itemsSeen` (one mark per bot, shared with a
// paired phone), raised at once by this window's own marks so the Activity dot clears before the bot list
// re-reads, plus per-item seen marks for individual items opened in Activity without clearing the bot's rest.
import type { Bot } from '../../../shared/bot-types'
import { parseBotItemEventId } from '../../../shared/bots/bot-items'
import { botRefKey, callBotRpc, type BotRef } from './bot-hosts'

// Bounded: a mark matters only until the bot list's next read carries it.
const MAX_MARKS = 50
const MAX_ITEMS_PER_BOT = 200

const marks = new Map<string, number>()
const itemMarks = new Map<string, Map<string, number>>()
const listeners = new Set<() => void>()
let version = 0

function notify(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

export function subscribeBotItemsSeen(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Monotonic revision of this window's bot and per-item seen marks, for React subscriptions. */
export function readBotItemsSeenVersion(): number {
  return version
}

/** The bot's seen mark, as an event id number; 0 before anything was seen. */
export function readBotItemsSeen(bot: Pick<Bot, 'id' | 'hostId' | 'itemsSeen'>): number {
  return Math.max(bot.itemsSeen ?? 0, marks.get(botRefKey(bot)) ?? 0)
}

/** The newest event on a single item this window already opened in Activity; 0 if never opened here. */
export function readBotItemSeen(bot: BotRef, uid: string): number {
  return itemMarks.get(botRefKey(bot))?.get(uid) ?? 0
}

function recordItemSeen(bot: BotRef, uid: string, eventId: number): boolean {
  if (eventId <= 0) {
    return false
  }
  const key = botRefKey(bot)
  let byUid = itemMarks.get(key)
  if (!byUid) {
    byUid = new Map()
  } else {
    itemMarks.delete(key)
  }
  if (eventId <= (byUid.get(uid) ?? 0)) {
    itemMarks.set(key, byUid)
    return false
  }
  byUid.delete(uid)
  byUid.set(uid, eventId)
  if (byUid.size > MAX_ITEMS_PER_BOT) {
    const oldestUid = byUid.keys().next().value
    if (oldestUid !== undefined) {
      byUid.delete(oldestUid)
    }
  }
  itemMarks.set(key, byUid)
  if (itemMarks.size > MAX_MARKS) {
    const oldestBot = itemMarks.keys().next().value
    if (oldestBot !== undefined) {
      itemMarks.delete(oldestBot)
    }
  }
  return true
}

/** Marks one item seen at `eventId` in this window without moving the bot's mark for its other items. */
export function noteBotItemSeen(bot: BotRef, uid: string, eventId: number): void {
  if (recordItemSeen(bot, uid, eventId)) {
    notify()
  }
}

/** Marks several items seen in one notification (e.g. Mark all read). */
export function noteBotItemsSeenMany(
  entries: readonly { bot: BotRef; uid: string; eventId: number }[]
): void {
  let changed = false
  for (const entry of entries) {
    if (recordItemSeen(entry.bot, entry.uid, entry.eventId)) {
      changed = true
    }
  }
  if (changed) {
    notify()
  }
}

/** Takes a host's reply that the bot's mark moved (`e41`); a lower one changes nothing. */
export function noteBotItemsSeen(bot: BotRef, seenEventId: string): void {
  const seen = parseBotItemEventId(seenEventId)
  const key = botRefKey(bot)
  if (seen === null || seen <= (marks.get(key) ?? 0)) {
    return
  }
  marks.delete(key)
  marks.set(key, seen)
  const oldest = marks.size > MAX_MARKS ? marks.keys().next().value : undefined
  if (oldest !== undefined) {
    marks.delete(oldest)
  }
  notify()
}

/** Marks the bot's items seen on its host, up to `seenEventId` when named so unseen later events stay unread. */
export function markBotItemsSeen(bot: BotRef, seenEventId?: string): Promise<void> {
  return callBotRpc<{ seenEventId?: string }>(bot, 'bots.items.owner.opened', {
    botId: bot.id,
    ...(seenEventId ? { seenEventId } : {})
  })
    .then((result) => {
      if (result?.seenEventId) {
        noteBotItemsSeen(bot, result.seenEventId)
      }
    })
    .catch((error: unknown) => console.warn('[bots] items: marking them seen failed', error))
}

export function resetBotItemsSeenForTest(): void {
  marks.clear()
  itemMarks.clear()
  listeners.clear()
  version = 0
}
