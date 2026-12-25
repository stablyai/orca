// The queue behind bot-item-mark-host-sync: each bot's edits and prune asks, as `bots.items.owner.mark` calls, a
// failed call put back, and which prune asks were already sent from which list read.
import { createHostRetryBackoff } from '@/lib/send-retry-scheduling'
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  botItemActivityMarkKey,
  sameBotItemActivityMark,
  type BotItemActivityMark
} from '../../../shared/bots/items/bot-item-activity-marks'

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

/** True while an edit of the key's item is queued. */
export function hasQueuedBotItemMarkEdit(queues: BotItemMarkQueues, key: string): boolean {
  const parts = splitBotItemMarkKey(key)
  const entry = parts && queues.get(`${parts.hostId}\u0000${parts.botId}`)
  return Boolean(parts && entry && Object.hasOwn(entry.marks, parts.uid))
}

/** Per key, how many sends of it are unanswered. */
export function createBotItemMarkSendCounts() {
  const counts = new Map<string, number>()
  return {
    add: (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1),
    release(key: string): void {
      const count = counts.get(key) ?? 0
      if (count <= 1) {
        counts.delete(key)
      } else {
        counts.set(key, count - 1)
      }
    },
    has: (key: string) => counts.has(key),
    clear: () => counts.clear()
  }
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

/** Per key, the list read (`token`) and mark a prune ask was last sent for: one the host checked and kept isn't
 *  sent again until either moves. The least recently asked key goes first past the marks' own bound. */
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
    /** Forgets the key's last ask: one the host couldn't check is asked again by the next list read too. */
    forget: (key: string) => tried.delete(key),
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

/** True when the host answered a prune call without checking it (`pruneUnverified`): its asks are to be retried. */
export function isBotItemMarkPruneUnverified(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'pruneUnverified' in result &&
    result.pruneUnverified === true
  )
}

/**
 * Prune asks the host answered without checking: each goes back in the queue and backs off on its own, so neither
 * the bot's edits nor its other asks wait on it, and isn't noted as tried, so the bot's next list read may ask
 * again too. A backoff is kept only while its ask is queued or on its way, and for at most the marks' own bound.
 */
export function createBotItemMarkPruneRetries(
  tries: ReturnType<typeof createBotItemMarkPruneTries>
) {
  const backoff = createHostRetryBackoff()
  /** Keys with a backoff, least recently failed first. */
  const backingOff = new Set<string>()
  const forget = (key: string): void => {
    backoff.succeed(key)
    backingOff.delete(key)
  }
  return {
    /**
     * Takes what of the bot's queue goes now: its edits and each prune ask not backing off; the rest stay queued
     * until `heldUntil`. `send` is null when only held asks are queued.
     */
    take(
      queues: BotItemMarkQueues,
      botKey: string,
      now: number
    ): { send: BotItemMarkQueue | null; heldUntil: number | null } {
      const entry = queues.get(botKey)
      if (!entry) {
        return { send: null, heldUntil: null }
      }
      const prune = new Set<string>()
      const held = new Set<string>()
      let heldUntil: number | null = null
      for (const uid of entry.prune) {
        const at = backoff.dueAt(botItemActivityMarkKey(entry.bot.hostId, entry.bot.id, uid))
        if (at > now) {
          held.add(uid)
          heldUntil = Math.min(heldUntil ?? at, at)
        } else {
          prune.add(uid)
        }
      }
      if (held.size === 0) {
        queues.delete(botKey)
        return { send: entry, heldUntil: null }
      }
      queues.set(botKey, { ...entry, marks: {}, prune: held })
      const send = { marks: entry.marks, prune }
      return { send: Object.keys(send.marks).length + prune.size > 0 ? send : null, heldUntil }
    },
    /** Takes the host's answer to a call: when its prune asks were requeued unchecked, the time to retry them. */
    answered(
      bot: Pick<Bot, 'id' | 'hostId'>,
      call: BotItemMarkCall,
      result: unknown,
      queueOf: () => BotItemMarkQueue
    ): number | null {
      const uids = call.prune ?? []
      if (uids.length === 0 || !isBotItemMarkPruneUnverified(result)) {
        uids.forEach((uid) => forget(botItemActivityMarkKey(bot.hostId, bot.id, uid)))
        return null
      }
      // An ask whose item this window edited since is dropped, not retried: the edit is newer than what it saw.
      const queue = queueOf()
      let retryAt: number | null = null
      for (const uid of uids) {
        const key = botItemActivityMarkKey(bot.hostId, bot.id, uid)
        tries.forget(key)
        if (Object.hasOwn(queue.marks, uid)) {
          forget(key)
          continue
        }
        const at = backoff.fail(key)
        retryAt = Math.min(retryAt ?? at, at)
        backingOff.delete(key)
        backingOff.add(key)
        const oldest =
          backingOff.size > BOT_ITEM_ACTIVITY_MARKS_MAX
            ? backingOff.values().next().value
            : undefined
        if (oldest !== undefined) {
          forget(oldest)
        }
      }
      requeueBotItemMarkCall(queue, { ...call, marks: {} })
      // Null when every ask was dropped: an Infinity deadline would fire the flush timer at once.
      return retryAt
    },
    /** The ask left the queue unsent or unchecked for good: an edit replaced it, or the host refused the call. */
    forget,
    clear(): void {
      backoff.clear()
      backingOff.clear()
    }
  }
}
