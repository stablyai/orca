// The queue behind bot-item-mark-host-sync: each bot's edits and inferred prunes, as `bots.items.owner.mark` calls,
// a failed call put back, and which prunes were already sent from which list read.
import type { Bot } from '../../../shared/bot-types'
import type { BotItemsListRead } from '../../../shared/bots/bot-item-schema'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  sameBotItemActivityMark,
  type BotItemActivityMark,
  type BotItemActivityMarkPrune
} from '../../../shared/bots/bot-item-activity-marks'

/** One bot's queued changes, by item uid. */
export type BotItemMarkQueue = {
  marks: Record<string, BotItemActivityMark | null>
  /** Cleanups this window inferred; the host applies each only while it still holds. */
  prunes: Record<string, BotItemActivityMarkPrune>
}

/** Every bot's queue, by `hostId\0botId`. */
export type BotItemMarkQueues = Map<string, BotItemMarkQueue & { bot: Pick<Bot, 'id' | 'hostId'> }>

export function splitBotItemMarkKey(
  key: string
): { hostId: string; botId: string; uid: string } | null {
  const [hostId, botId, uid] = key.split('\u0000')
  return hostId && botId && uid ? { hostId, botId, uid } : null
}

/** The bot's queue, made empty when it has none. */
export function botItemMarkQueueOf(queues: BotItemMarkQueues, hostId: string, botId: string) {
  const botKey = `${hostId}\u0000${botId}`
  let entry = queues.get(botKey)
  if (!entry) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostId is the bot's own host id, split from a key built from it.
    entry = { bot: { id: botId, hostId: hostId as Bot['hostId'] }, marks: {}, prunes: {} }
    queues.set(botKey, entry)
  }
  return entry
}

export type BotItemMarkCall = {
  botId: string
  marks: Record<string, BotItemActivityMark | null>
  prunes?: Record<string, BotItemActivityMarkPrune>
}

/**
 * The queue as calls, each with at most a call's worth of edits and of prunes. A call's edits apply before its
 * prunes, so a prune of an item edited in the same call finds the edit and stands down.
 */
export function botItemMarkCalls(botId: string, queue: BotItemMarkQueue): BotItemMarkCall[] {
  const uids = Object.keys(queue.marks)
  const pruneUids = Object.keys(queue.prunes)
  const calls: BotItemMarkCall[] = []
  const count = Math.max(uids.length, pruneUids.length)
  for (let start = 0; start < count; start += BOT_ITEM_ACTIVITY_MARKS_PER_CALL) {
    const end = start + BOT_ITEM_ACTIVITY_MARKS_PER_CALL
    const marks = Object.fromEntries(uids.slice(start, end).map((uid) => [uid, queue.marks[uid]]))
    const prunes = pruneUids.slice(start, end).map((uid) => [uid, queue.prunes[uid]])
    calls.push({
      botId,
      marks,
      ...(prunes.length > 0 ? { prunes: Object.fromEntries(prunes) } : {})
    })
  }
  return calls
}

/** A failed call goes back in the queue, unless a newer change of the same item is already there. */
export function requeueBotItemMarkCall(queue: BotItemMarkQueue, call: BotItemMarkCall): void {
  for (const [uid, mark] of Object.entries(call.marks)) {
    if (!Object.hasOwn(queue.marks, uid)) {
      queue.marks[uid] = mark
    }
  }
  for (const [uid, prune] of Object.entries(call.prunes ?? {})) {
    if (!Object.hasOwn(queue.prunes, uid)) {
      queue.prunes[uid] = prune
    }
  }
}

/** Per key, the prune last sent and the list read it came from: a refused one isn't sent again until either moves. */
export function createBotItemMarkPruneTries() {
  const tried = new Map<string, { from: BotItemActivityMark; source: BotItemsListRead }>()
  return {
    /** True, and noted, unless this prune was already sent from this list read. */
    take(key: string, prune: BotItemActivityMarkPrune, source: BotItemsListRead): boolean {
      const last = tried.get(key)
      if (last?.source === source && sameBotItemActivityMark(last.from, prune.from)) {
        return false
      }
      if (tried.size >= BOT_ITEM_ACTIVITY_MARKS_MAX) {
        tried.clear()
      }
      tried.set(key, { from: prune.from, source })
      return true
    },
    clear: () => tried.clear()
  }
}

/**
 * Queues each prune not already sent from `source` (its list read); a key with an edit of this window's still on
 * its way is skipped, as that edit is newer than what the prune saw and the next list decides again. True when any
 * was queued.
 */
export function addBotItemMarkPrunes(
  queues: BotItemMarkQueues,
  tries: ReturnType<typeof createBotItemMarkPruneTries>,
  prunes: Readonly<Record<string, BotItemActivityMarkPrune>>,
  source: BotItemsListRead,
  isProtected: (key: string) => boolean
): boolean {
  let queued = false
  for (const [key, prune] of Object.entries(prunes)) {
    const parts = splitBotItemMarkKey(key)
    if (!parts || isProtected(key) || !tries.take(key, prune, source)) {
      continue
    }
    botItemMarkQueueOf(queues, parts.hostId, parts.botId).prunes[parts.uid] = prune
    queued = true
  }
  return queued
}
