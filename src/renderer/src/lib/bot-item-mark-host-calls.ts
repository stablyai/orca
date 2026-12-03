// The queue behind bot-item-mark-host-sync: each bot's edits and prune asks, as `bots.items.owner.mark` calls, a
// failed call put back, and which prune asks were already sent from which list read.
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  sameBotItemActivityMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'

/** One bot's queued changes, by item uid. */
export type BotItemMarkQueue = {
  marks: Record<string, BotItemActivityMark | null>
  /** Items whose marks this window thinks no longer decide anything; the host checks each against its items. */
  prune: Set<string>
}

/** Every bot's queue, by `hostId\0botId`. */
export type BotItemMarkQueues = Map<string, BotItemMarkQueue & { bot: Pick<Bot, 'id' | 'hostId'> }>

export type BotItemMarkCall = {
  botId: string
  marks: Record<string, BotItemActivityMark | null>
  prune?: string[]
}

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
    entry = { bot: { id: botId, hostId: hostId as Bot['hostId'] }, marks: {}, prune: new Set() }
    queues.set(botKey, entry)
  }
  return entry
}

/**
 * The queue as calls of at most a call's worth each: edits first, prune asks in calls of their own, so a host that
 * can't check a prune never holds back an edit.
 */
export function botItemMarkCalls(botId: string, queue: BotItemMarkQueue): BotItemMarkCall[] {
  const calls: BotItemMarkCall[] = []
  const uids = Object.keys(queue.marks)
  for (let start = 0; start < uids.length; start += BOT_ITEM_ACTIVITY_MARKS_PER_CALL) {
    const part = uids.slice(start, start + BOT_ITEM_ACTIVITY_MARKS_PER_CALL)
    calls.push({ botId, marks: Object.fromEntries(part.map((uid) => [uid, queue.marks[uid]])) })
  }
  const prune = [...queue.prune]
  for (let start = 0; start < prune.length; start += BOT_ITEM_ACTIVITY_MARKS_PER_CALL) {
    calls.push({
      botId,
      marks: {},
      prune: prune.slice(start, start + BOT_ITEM_ACTIVITY_MARKS_PER_CALL)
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
  for (const uid of call.prune ?? []) {
    if (!Object.hasOwn(queue.marks, uid)) {
      queue.prune.add(uid)
    }
  }
}

/** Per key, the list read (`token`) and mark a prune ask was last sent for: one the host refused isn't sent again
 *  until either moves. The least recently asked key goes first past the marks' own bound. */
export function createBotItemMarkPruneTries() {
  const tried = new Map<string, { token: number; mark: BotItemActivityMark }>()
  return {
    /** True, and noted, unless this key was already asked about for this list read and mark. */
    take(key: string, mark: BotItemActivityMark, token: number): boolean {
      const last = tried.get(key)
      if (last?.token === token && sameBotItemActivityMark(last.mark, mark)) {
        return false
      }
      tried.delete(key)
      tried.set(key, { token, mark })
      const oldest =
        tried.size > BOT_ITEM_ACTIVITY_MARKS_MAX ? tried.keys().next().value : undefined
      if (oldest !== undefined) {
        tried.delete(oldest)
      }
      return true
    },
    clear: () => tried.clear()
  }
}

/**
 * Queues a prune ask for each mark not already asked about from this list read; a key with an edit of this
 * window's queued or on its way is skipped, as that edit is newer than what the ask saw. True when any was queued.
 */
export function addBotItemMarkPrunes(
  queues: BotItemMarkQueues,
  tries: ReturnType<typeof createBotItemMarkPruneTries>,
  marks: Readonly<Record<string, BotItemActivityMark>>,
  token: number,
  isProtected: (key: string) => boolean
): boolean {
  let queued = false
  for (const [key, mark] of Object.entries(marks)) {
    const parts = splitBotItemMarkKey(key)
    if (!parts || isProtected(key) || !tries.take(key, mark, token)) {
      continue
    }
    botItemMarkQueueOf(queues, parts.hostId, parts.botId).prune.add(parts.uid)
    queued = true
  }
  return queued
}
