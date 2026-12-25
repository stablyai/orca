// The newest item event this caller has seen on each bot: the host's `itemsSeen` (the caller's own mark from
// the host), raised at once by this window's own marks so the Activity dot clears before the bot list
// re-reads. Per-item marks are Activity's persisted `botItemActivityMarks`. Activity's clear of every item
// through an event (`itemsCleared`) is this window's own until the bot list carries it.
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../shared/bot-types'
import { botItemEventId, parseBotItemEventId } from '../../../shared/bots/items/bot-items'
import { botRefKey, callBotRpc, type BotRef } from './bot-hosts'

// Bounded: a mark matters only until the bot list's next read carries it.
const MAX_MARKS = 50

const marks = new Map<string, number>()
const clears = new Map<string, number>()
// The call never reached the host or got no answer: the clear goes again, unlike a host's refusal.
const UNDELIVERED_CODES = new Set([
  'runtime_manually_disconnected',
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'runtime_timeout',
  'remote_runtime_timeout',
  'remote_runtime_busy',
  'runtime_rpc_queue_overloaded',
  'runtime_idle_stopped',
  'runtime_environment_changed',
  'relay_credential_unavailable'
])
/** Bots whose clear is on its way, so a bot list read meanwhile doesn't send it again. */
const sendingClears = new Set<string>()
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

function raise(cursors: Map<string, number>, bot: BotRef, at: number | null): void {
  const key = botRefKey(bot)
  if (at === null || at <= (cursors.get(key) ?? 0)) {
    return
  }
  cursors.delete(key)
  cursors.set(key, at)
  // Oldest first, never the one just raised; a clear on its way stays, so a newer one behind it still goes.
  for (const candidate of cursors.keys()) {
    if (cursors.size <= MAX_MARKS) {
      break
    }
    if (candidate !== key && (cursors !== clears || !sendingClears.has(candidate))) {
      cursors.delete(candidate)
    }
  }
  notify()
}

/** Takes a host's reply that the bot's mark moved (`e41`); a lower one changes nothing. */
export function noteBotItemsSeen(bot: BotRef, seenEventId: string): void {
  raise(marks, bot, parseBotItemEventId(seenEventId))
}

/** Every item of the bot cleared through this event id; 0 when none. */
export function readBotItemsCleared(bot: Pick<Bot, 'id' | 'hostId' | 'itemsCleared'>): number {
  return Math.max(bot.itemsCleared ?? 0, clears.get(botRefKey(bot)) ?? 0)
}

function setCleared(key: string, through: number | undefined): void {
  if (through === undefined) {
    clears.delete(key)
  } else {
    clears.set(key, through)
  }
  notify()
}

function sendCleared(bot: BotRef): void {
  const key = botRefKey(bot)
  const through = clears.get(key)
  if (through === undefined || sendingClears.has(key)) {
    return
  }
  sendingClears.add(key)
  const call = { botId: bot.id, marks: {}, clearedThrough: botItemEventId(through) }
  callBotRpc<{ clearedThrough?: string }>(bot, 'bots.items.owner.mark', call, { background: true })
    .then((result) => {
      // The host never clears past its newest event: hold what it kept, unless a newer clear is on its way.
      const held = parseBotItemEventId(result?.clearedThrough ?? '') ?? through
      if (held < through && clears.get(key) === through) {
        setCleared(key, held)
      }
    })
    .catch((error: unknown) => {
      // A refusal is final: the rows show again. Anything else is sent again on the bot list's next read.
      const refused = error instanceof RuntimeRpcCallError && !UNDELIVERED_CODES.has(error.code)
      if (refused && clears.get(key) === through) {
        setCleared(key, undefined)
      }
      console.warn('[bots] items: clearing them on the host failed', error)
    })
    .finally(() => {
      sendingClears.delete(key)
      if ((clears.get(key) ?? 0) > through) {
        sendCleared(bot)
      }
    })
}

/** Clears every item of the bot through an event id on its host; shown here at once. */
export function markBotItemsCleared(bot: BotRef, through: number): void {
  raise(clears, bot, through)
  sendCleared(bot)
}

/** Sends this window's clear again when the bot's host, as its bot list shows, doesn't hold it yet. */
export function resendBotItemsCleared(bot: Pick<Bot, 'id' | 'hostId' | 'itemsCleared'>): void {
  const key = botRefKey(bot)
  const through = clears.get(key)
  if (through === undefined) {
    return
  }
  if (through > (bot.itemsCleared ?? 0)) {
    sendCleared(bot)
  } else if (!sendingClears.has(key)) {
    // Held by the host: its bot list carries it from now on, with the same value.
    clears.delete(key)
  }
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
  clears.clear()
  sendingClears.clear()
  listeners.clear()
  version = 0
}
