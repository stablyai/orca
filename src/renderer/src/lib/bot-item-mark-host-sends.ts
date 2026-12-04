// The sends behind bot-item-mark-host-sync: each bot's queue head goes after a short debounce, one call (or one
// Mark all read) per bot at a time, so the host applies a bot's intents in the order they were made.
import { useAppStore } from '@/store'
import { callBotRpc } from '@/lib/bot-hosts'
import { readBotHostItemsWatermark, readBotHostState } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { createDeadlineTimer } from '@/lib/send-retry-scheduling'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  botItemMarkCalls,
  botItemMarkQueueOf,
  requeueBotItemMarkCall,
  splitBotItemMarkKey,
  type BotItemMarkCall
} from './bot-item-mark-host-calls'
import {
  botItemActivityMarkKey,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import {
  enqueueBotItemMarks,
  enqueueBotItemReadAll,
  mayResendBotItemReadAll,
  nextBotItemIntent,
  settleBotItemIntent,
  type BotItemIntentEntry,
  type BotItemMarkPatch
} from '../../../shared/bots/bot-item-intent-queue'
import type { BotItemIntent } from '../../../shared/bots/bot-item-read-state'
import { activityMarkSeedKey } from '../../../shared/agent-status/activity-marks/activity-mark-seeds'
import {
  botKeyOf,
  bumpBotItemMarkOverlay,
  inFlight,
  intentQueueOf,
  intents,
  pruneRetries,
  prunes,
  queuedEdits,
  readAllAborts,
  retries,
  sendingBots,
  sync,
  unsupportedHosts,
  type BotItemReadAllControl,
  type BotItemReadAllJob,
  type BotOnHost,
  type IntentQueue
} from './bot-item-mark-host-state'

type IntentEntry = BotItemIntentEntry<BotItemReadAllJob>

const SEND_DEBOUNCE_MS = 100
const MARK_METHOD = 'bots.items.owner.mark'

const sendTimer = createDeadlineTimer(() => flush())
export const scheduleBotItemMarkFlush = sendTimer.scheduleBy
export const cancelBotItemMarkFlush = sendTimer.cancel

/** Unseeded bots whose local-only marks are on their way; seeded once a send of the bot succeeds. */
export const seedingBots = new Set<string>()

/** Hooks the sync sets: a send's reply is adopted through it. */
export const sendHooks = {
  adoptReply: (_bot: BotOnHost, _reply: unknown): boolean => false
}

function soon(): void {
  scheduleBotItemMarkFlush(Date.now() + SEND_DEBOUNCE_MS)
}

/** Queues this window's edit of one item, behind the bot's earlier intents; `unread`: it marks the item Unread. */
export function queueBotItemMark(
  key: string,
  mark: BotItemActivityMark | null,
  unread: boolean
): void {
  const parts = splitBotItemMarkKey(key)
  if (!parts || unsupportedHosts.has(parts.hostId)) {
    return
  }
  const { hostId, botId, uid } = parts
  enqueueBotItemMarks(intentQueueOf(hostId, botId), ++sync.lastSeq, { [uid]: mark }, unread)
  // An edit is newer than any prune ask about the same item.
  prunes.get(botKeyOf(hostId, botId))?.prune.delete(uid)
  pruneRetries.forget(key)
  bumpBotItemMarkOverlay()
  soon()
}

/** Queues a Mark all read of the bot up to `through`, behind every edit made before it. */
export function queueBotItemReadAllIntent(
  bot: BotOnHost,
  through: number,
  job: BotItemReadAllJob
): { seq: number } {
  const seq = ++sync.lastSeq
  enqueueBotItemReadAll(intentQueueOf(bot.hostId, bot.id), seq, through, Symbol('readAll'), job)
  // It drops the queued edits it covers.
  bumpBotItemMarkOverlay()
  soon()
  return { seq }
}

/** Sends again what is waiting, as once a host's bots are read. */
export function flushBotItemMarksSoon(): void {
  if (intents.size > 0 || prunes.size > 0) {
    soon()
  }
}

function scheduleRetry(bot: BotOnHost, at: number | null): void {
  // An offline host is retried when its bots are next read (adoptHostMarks), not on a timer.
  if (at !== null && readBotHostState(bot.hostId) !== 'offline') {
    scheduleBotItemMarkFlush(at)
  }
}

function flush(): void {
  const now = Date.now()
  let nextRetryAt: number | null = null
  for (const botKey of new Set([...intents.keys(), ...prunes.keys()])) {
    const bot = intents.get(botKey)?.bot ?? prunes.get(botKey)?.bot
    // An offline host's marks wait in the queue for its next read.
    if (!bot || sendingBots.has(botKey) || readBotHostState(bot.hostId) === 'offline') {
      continue
    }
    // A host backing off waits for its own deadline; other hosts' marks still go now.
    const retryAt = retries.dueAt(bot.hostId)
    if (retryAt > now) {
      nextRetryAt = Math.min(nextRetryAt ?? retryAt, retryAt)
      continue
    }
    const queue = intents.get(botKey)?.queue
    const head = queue ? nextBotItemIntent(queue) : null
    if (queue && head?.kind === 'readAll') {
      sendReadAll(bot, botKey, queue, head)
      continue
    }
    if (queue?.entries.length === 0 || unsupportedHosts.has(bot.hostId)) {
      intents.delete(botKey)
      if (queue?.entries.length) {
        bumpBotItemMarkOverlay()
      }
    }
    // Prune asks the host couldn't check wait for their own deadline; the bot's edits don't wait on them.
    const { send, heldUntil } = pruneRetries.take(prunes, botKey, now)
    if (heldUntil !== null) {
      nextRetryAt = Math.min(nextRetryAt ?? heldUntil, heldUntil)
    }
    const prune = send?.prune ?? new Set<string>()
    const marksHead = head?.kind === 'marks' && !unsupportedHosts.has(bot.hostId) ? head : null
    if (!unsupportedHosts.has(bot.hostId) && (marksHead || prune.size > 0)) {
      sendMarks(bot, botKey, marksHead, prune)
    }
  }
  if (nextRetryAt !== null) {
    scheduleBotItemMarkFlush(nextRetryAt)
  }
}

function sendMarks(
  bot: BotOnHost,
  botKey: string,
  head: Extract<IntentEntry, { kind: 'marks' }> | null,
  prune: ReadonlySet<string>
): void {
  const marks = head?.marks ?? {}
  if (head) {
    head.sent = true
  }
  sendingBots.add(botKey)
  const sentIn = sync.generation
  const watermark = readBotHostItemsWatermark(bot.hostId)
  // Bot list reads begun before this send are dropped, and the host is read again once it lands, so a
  // mark another device moved meanwhile is adopted from fresh state rather than a list older than the send.
  const endUpdate = beginBotHostUpdate(bot.hostId)
  const keys = Object.keys(marks).map((uid) => botItemActivityMarkKey(bot.hostId, bot.id, uid))
  keys.forEach(inFlight.add)
  const failed: BotItemMarkPatch = {}
  // What an answered prune ask checks against: an edit queued since is newer than what it saw.
  const pruneQueueOf = () => ({
    marks: queuedEdits(botKey),
    prune: botItemMarkQueueOf(prunes, bot.hostId, bot.id).prune
  })
  const sends = botItemMarkCalls(bot.id, { marks, prune: new Set(prune) }).map((call) => {
    const edits = Object.keys(call.marks).length > 0
    const params: BotItemMarkCall & { intent?: BotItemIntent } =
      watermark && head && edits
        ? { ...call, intent: { client: sync.client, seq: head.seq } }
        : call
    return callBotRpc<unknown>(bot, MARK_METHOD, params, { background: true })
      .then((result) => {
        if (sentIn !== sync.generation) {
          return true
        }
        retries.succeed(bot.hostId)
        scheduleRetry(bot, pruneRetries.answered(bot, call, result, pruneQueueOf))
        if (watermark && edits) {
          sendHooks.adoptReply(bot, result)
        }
        return true
      })
      .catch((error: unknown) => {
        if (sentIn !== sync.generation) {
          return false
        }
        if (error instanceof RuntimeRpcCallError) {
          // The host answered (no such method, a deleted bot, a rejected mark): resending can't change that.
          pruneRetries.answered(bot, call, null, pruneQueueOf)
          if (error.code === 'method_not_found') {
            unsupportedHosts.add(bot.hostId)
          } else if (error.code === 'item_changed') {
            // Nothing applied: the host already took this call (a resend after a lost reply) or a later one of
            // this window. Never sent again under its number: the edit settles, and the host's marks are read
            // afresh once this send ends (beginBotHostUpdate), so what the host holds now decides the row.
          } else {
            console.warn('[bots] items: the host refused Activity marks; dropped', error)
          }
        } else {
          console.warn('[bots] items: saving Activity marks on the host failed; retrying', error)
          Object.assign(failed, call.marks)
          requeueBotItemMarkCall(pruneQueueOf(), { ...call, marks: {} })
          scheduleRetry(bot, retries.fail(bot.hostId))
        }
        return false
      })
  })
  void Promise.all(sends).then((results) => {
    if (sentIn === sync.generation) {
      if (seedingBots.has(botKey) && results.every(Boolean)) {
        seedingBots.delete(botKey)
        useAppStore.getState().addActivityMarkSeed(activityMarkSeedKey('bot', botKey))
      }
      const queue = intents.get(botKey)?.queue
      if (head && queue) {
        settleMarks(queue, head, failed)
      }
      keys.forEach(inFlight.release)
      sendingBots.delete(botKey)
      bumpBotItemMarkOverlay()
      flushBotItemMarksSoon()
    }
    void endUpdate()
  })
}

/** A sent edit leaves the queue; what failed in transport goes again first, unless a later edit of the same
 *  item is already queued behind it. */
function settleMarks(
  queue: IntentQueue,
  head: Extract<IntentEntry, { kind: 'marks' }>,
  failed: BotItemMarkPatch
): void {
  const later = new Set(
    queue.entries.flatMap((entry) =>
      entry !== head && entry.kind === 'marks' ? Object.keys(entry.marks) : []
    )
  )
  const again = Object.entries(failed).filter(([uid]) => !later.has(uid))
  if (again.length === 0) {
    settleBotItemIntent(queue, head)
    return
  }
  head.marks = Object.fromEntries(again)
  head.sent = false
}

function sendReadAll(
  bot: BotOnHost,
  botKey: string,
  queue: IntentQueue,
  head: Extract<IntentEntry, { kind: 'readAll' }>
): void {
  head.sent = true
  sendingBots.add(botKey)
  const sentIn = sync.generation
  const abort = new AbortController()
  readAllAborts.add(abort)
  const endUpdate = beginBotHostUpdate(bot.hostId)
  const control: BotItemReadAllControl = {
    intent: { client: sync.client, seq: head.seq },
    signal: abort.signal,
    isCurrent: () =>
      sentIn === sync.generation && !abort.signal.aborted && queue.entries[0] === head,
    mayResend: () => mayResendBotItemReadAll(queue, head)
  }
  void head.readAll
    .run(control)
    .catch((error: unknown) => console.warn('[bots] items: Mark all read failed', error))
    .then(() => {
      readAllAborts.delete(abort)
      if (sentIn === sync.generation) {
        // Every way it ends lets the bot's next intent go.
        settleBotItemIntent(queue, head)
        if (queue.entries.length === 0 && intents.get(botKey)?.queue === queue) {
          intents.delete(botKey)
        }
        sendingBots.delete(botKey)
        bumpBotItemMarkOverlay()
        flushBotItemMarksSoon()
      }
      void endUpdate()
    })
}
