// The newest item event each bot's owner has seen: the host's `itemsSeen` (one mark per bot, shared with a
// paired phone), raised at once by this window's own marks so the Activity dot clears before the bot list
// re-reads. Per-item marks are Activity's persisted `botItemActivityMarks`.
import type { Bot } from '../../../shared/bot-types'
import { parseBotItemEventId } from '../../../shared/bots/bot-items'
import { botRefKey, callBotRpc, type BotRef } from './bot-hosts'

// Bounded: a mark matters only until the bot list's next read carries it.
const MAX_MARKS = 50

const marks = new Map<string, number>()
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

/** Monotonic revision of this window's bot seen marks, for React subscriptions. */
export function readBotItemsSeenVersion(): number {
  return version
}

/** The bot's seen mark, as an event id number; 0 before anything was seen. */
export function readBotItemsSeen(bot: Pick<Bot, 'id' | 'hostId' | 'itemsSeen'>): number {
  return Math.max(bot.itemsSeen ?? 0, marks.get(botRefKey(bot)) ?? 0)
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
  listeners.clear()
  version = 0
}
