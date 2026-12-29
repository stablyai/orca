// Activity's marks on bot items live on each bot's host (`itemActivityMarks` on the bot), so the desktop, a
// paired desktop and the phone agree. This window sends its per-item changes there and adopts the host's
// marks as each bot list read lands; hosts without the field keep the marks on this device only.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useAppStore } from '@/store'
import { callBotRpc } from '@/lib/bot-hosts'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isBotHostAway } from '@/lib/bot-host-views'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { createDeadlineTimer, createHostRetryBackoff } from '@/lib/send-retry-scheduling'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isIdleStopRefusal } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import type { Bot } from '../../../shared/bot-types'
import {
  addBotItemMarkPrunes,
  botItemMarkCalls,
  createBotItemMarkPruneRetries,
  createBotItemMarkPruneTries,
  createBotItemMarkSendCounts,
  hasQueuedBotItemMarkEdit,
  requeueBotItemMarkCall,
  botItemMarkQueueOf,
  splitBotItemMarkKey as splitKey,
  type BotItemMarkQueues
} from './bot-item-mark-host-calls'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  botItemActivityMarkKey,
  botItemMarkKeysByBot,
  sameBotItemActivityMark as sameMark,
  type BotItemActivityMark
} from '../../../shared/bots/items/bot-item-activity-marks'
import { activityMarkSeedKey } from '../../../shared/agent-status/activity-marks/activity-mark-seeds'

type Marks = Readonly<Record<string, BotItemActivityMark>>
type BotOnHost = Pick<Bot, 'id' | 'hostId'>

const SEND_DEBOUNCE_MS = 100
const MARK_METHOD = 'bots.items.owner.mark'

/** The marks this window last sent or adopted, so an adopted change is never sent back. */
let synced: Marks | null = null
/** Sends per key not yet answered: a bot list read from before the send must not undo them. */
const inFlight = createBotItemMarkSendCounts()
const sendingBots = new Set<string>()
/** True while host marks are being adopted, so the store change they cause is not sent back. */
let adopting = false
const retries = createHostRetryBackoff()
/** Bumped on stop: a send answered after it must not requeue or reschedule anything. */
let generation = 0
const pending: BotItemMarkQueues = new Map()
const pruneTries = createBotItemMarkPruneTries()
const pruneRetries = createBotItemMarkPruneRetries(pruneTries)
/** Bot hosts that lack the method; they keep marks on each device as before. */
const unsupportedHosts = new Set<string>()
const sendTimer = createDeadlineTimer(() => flush())
const scheduleFlush = sendTimer.scheduleBy
/** Bots adopted once since start: an unseeded bot's local-only marks are sent at most once a run. */
const adoptedBots = new Set<string>()
/** Unseeded bots whose local-only marks are on their way; seeded once a send of the bot succeeds. */
const seedingBots = new Set<string>()
/** Per bot, the host marks and local map last adopted with nothing held back, so an unchanged bot is skipped. */
const settledBots = new Map<string, { hostMarks: Marks; local: Marks }>()

const pendingEntry = (hostId: string, botId: string) => botItemMarkQueueOf(pending, hostId, botId)

function queue(key: string, mark: BotItemActivityMark | null): void {
  const parts = splitKey(key)
  if (!parts || unsupportedHosts.has(parts.hostId)) {
    return
  }
  const entry = pendingEntry(parts.hostId, parts.botId)
  entry.marks[parts.uid] = mark
  // An edit is newer than any prune ask about the same item.
  entry.prune.delete(parts.uid)
  pruneRetries.forget(key)
  scheduleFlush(Date.now() + SEND_DEBOUNCE_MS)
}

/** A key stays this window's while an edit for it is queued or a send of it is unanswered. */
function isProtected(key: string): boolean {
  return inFlight.has(key) || hasQueuedBotItemMarkEdit(pending, key)
}

function scheduleRetry(bot: BotOnHost, at: number | null): void {
  // An offline host is retried when its bots are next read (adoptHostMarks), not on a timer.
  if (at !== null && !isBotHostAway(bot.hostId)) {
    scheduleFlush(at)
  }
}

function flush(): void {
  const now = Date.now()
  let nextRetryAt: number | null = null
  for (const [botKey, { bot }] of pending) {
    // An offline host's marks wait in the queue for its next read.
    if (sendingBots.has(botKey) || isBotHostAway(bot.hostId)) {
      continue
    }
    // A host backing off waits for its own deadline; other hosts' marks still go now.
    const retryAt = retries.dueAt(bot.hostId)
    if (retryAt > now) {
      nextRetryAt = Math.min(nextRetryAt ?? retryAt, retryAt)
      continue
    }
    // Prune asks the host couldn't check wait for their own deadline; the bot's edits don't wait on them.
    const { send, heldUntil } = pruneRetries.take(pending, botKey, now)
    if (heldUntil !== null) {
      nextRetryAt = Math.min(nextRetryAt ?? heldUntil, heldUntil)
    }
    if (!send || unsupportedHosts.has(bot.hostId)) {
      continue
    }
    const { marks, prune } = send
    sendingBots.add(botKey)
    const sentIn = generation
    // Bot list reads begun before this send are dropped, and the host is read again once it lands, so a
    // mark another device moved meanwhile is adopted from fresh state rather than a list older than the send.
    const endUpdate = beginBotHostUpdate(bot.hostId)
    const keys = Object.keys(marks).map((uid) => botItemActivityMarkKey(bot.hostId, bot.id, uid))
    keys.forEach(inFlight.add)
    const sends: Promise<boolean>[] = []
    const queueOf = () => pendingEntry(bot.hostId, bot.id)
    for (const call of botItemMarkCalls(bot.id, { marks, prune })) {
      sends.push(
        callBotRpc(bot, MARK_METHOD, call, { background: true })
          .then((result) => {
            if (sentIn !== generation) {
              return true
            }
            retries.succeed(bot.hostId)
            scheduleRetry(bot, pruneRetries.answered(bot, call, result, queueOf))
            return true
          })
          .catch((error: unknown) => {
            if (sentIn !== generation) {
              return false
            }
            if (error instanceof RuntimeRpcCallError && !isIdleStopRefusal(error)) {
              // The host answered (no such method, a deleted bot, a rejected mark): resending can't change that.
              pruneRetries.answered(bot, call, null, queueOf)
              if (isMethodMissing(error, HOSTS_BEFORE.v1_4_288)) {
                unsupportedHosts.add(bot.hostId)
              } else {
                console.warn('[bots] items: the host refused Activity marks; dropped', error)
              }
            } else {
              console.warn(
                '[bots] items: saving Activity marks on the host failed; retrying',
                error
              )
              // Back in the queue, unless a newer edit of the same item is already there.
              requeueBotItemMarkCall(queueOf(), call)
              scheduleRetry(bot, retries.fail(bot.hostId))
            }
            return false
          })
      )
    }
    void Promise.all(sends).then((results) => {
      if (sentIn === generation) {
        if (seedingBots.has(botKey) && results.every(Boolean)) {
          seedingBots.delete(botKey)
          useAppStore.getState().addActivityMarkSeed(activityMarkSeedKey('bot', botKey))
        }
        keys.forEach(inFlight.release)
        sendingBots.delete(botKey)
        if (pending.size > 0) {
          scheduleFlush(Date.now() + SEND_DEBOUNCE_MS)
        }
      }
      void endUpdate()
    })
  }
  if (nextRetryAt !== null) {
    scheduleFlush(nextRetryAt)
  }
}

/**
 * Asks the bot's host to drop marks the inbox thinks no longer decide anything (`pruneBotItemMarksPatch`), instead
 * of dropping them here: the host checks each against its own items and this window adopts the result. False when
 * the host keeps no marks (or this sync isn't running): the caller then applies its cleanups on this device alone.
 * `token`: the list read they came from; a mark already asked about from it isn't asked about again.
 */
export function queueBotItemMarkPrunes(
  bot: BotOnHost,
  marks: Readonly<Record<string, BotItemActivityMark>>,
  token: number
): boolean {
  if (synced === null || unsupportedHosts.has(bot.hostId)) {
    return false
  }
  if (addBotItemMarkPrunes(pending, pruneTries, marks, token, isProtected)) {
    scheduleFlush(Date.now() + SEND_DEBOUNCE_MS)
  }
  return true
}

/** Adopts each bot's host marks for its items; a key this window is still sending keeps its own value. */
function adoptHostMarks(): void {
  const state = useAppStore.getState()
  // Before hydration the store holds none of this device's marks yet.
  if (!state.persistedUIReady) {
    return
  }
  // A retry held while its host was offline goes once the host's bots are read again.
  if (pending.size > 0) {
    scheduleFlush(Date.now() + SEND_DEBOUNCE_MS)
  }
  const current = state.botItemActivityMarks
  const seeds = new Set(state.activityMarkSeeds)
  let keysByBot: Map<string, string[]> | null = null
  const patch: Record<string, BotItemActivityMark | null> = {}
  for (const bot of readBots()) {
    const hostMarks = bot.itemActivityMarks
    if (hostMarks === undefined) {
      continue
    }
    const prefix = botItemActivityMarkKey(bot.hostId, bot.id, '')
    const botKey = prefix.slice(0, -1)
    const settled = settledBots.get(botKey)
    if (settled?.hostMarks === hostMarks && settled.local === current) {
      continue
    }
    keysByBot ??= botItemMarkKeysByBot(current)
    // Until this device has once sent a bot its own marks, a mark the host lacks may be one it never had.
    const seeded = seeds.has(activityMarkSeedKey('bot', botKey))
    const seedNow = !seeded && !adoptedBots.has(botKey)
    adoptedBots.add(botKey)
    let held = false
    let seeding = false
    for (const [uid, mark] of Object.entries(hostMarks)) {
      const key = prefix + uid
      if (isProtected(key)) {
        held = true
      } else if (!sameMark(current[key], mark)) {
        patch[key] = mark
      }
    }
    for (const key of keysByBot.get(botKey) ?? []) {
      if (Object.hasOwn(hostMarks, key.slice(prefix.length))) {
        continue
      }
      if (isProtected(key)) {
        held = true
      } else if (seedNow) {
        queue(key, current[key])
        seeding = true
        held = true
      } else if (!seeded) {
        // A seed send that didn't land this run: kept here until a later run sends it.
        held = true
      } else {
        patch[key] = null
      }
    }
    if (seeding) {
      seedingBots.add(botKey)
    } else if (seedNow) {
      useAppStore.getState().addActivityMarkSeed(activityMarkSeedKey('bot', botKey))
    }
    if (held) {
      settledBots.delete(botKey)
    } else {
      settledBots.set(botKey, { hostMarks, local: current })
    }
  }
  if (Object.keys(patch).length === 0) {
    return
  }
  adopting = true
  try {
    useAppStore.getState().applyBotItemActivityMarks(patch)
  } finally {
    adopting = false
  }
  synced = useAppStore.getState().botItemActivityMarks
  // Settled against the map as applied: the store's cap may evict, which must not unsettle every bot.
  for (const entry of settledBots.values()) {
    if (entry.local === current) {
      entry.local = synced
    }
  }
}

/** Starts syncing bot-item marks with each bot's host; returns the stop. */
export function startBotItemMarkHostSync(): () => void {
  synced = useAppStore.getState().botItemActivityMarks
  let ready = useAppStore.getState().persistedUIReady
  const stopStore = useAppStore.subscribe((state) => {
    const current = state.botItemActivityMarks
    if (!ready) {
      // Hydration's persisted map is not an edit: overlaps take the host's value on the first adoption.
      synced = current
      ready = state.persistedUIReady
      if (ready) {
        // Stopped before the microtask runs: adoption must not queue sends without subscriptions.
        const scheduledIn = generation
        queueMicrotask(() => {
          if (scheduledIn === generation) {
            adoptHostMarks()
          }
        })
      }
      return
    }
    if (current === synced) {
      return
    }
    const previous = synced ?? {}
    synced = current
    if (adopting) {
      return
    }
    for (const [key, mark] of Object.entries(current)) {
      if (!sameMark(previous[key], mark)) {
        queue(key, mark)
      }
    }
    // At the cap a missing key may be the store evicting its oldest mark, which the host must keep.
    if (Object.keys(current).length >= BOT_ITEM_ACTIVITY_MARKS_MAX) {
      return
    }
    for (const key of Object.keys(previous)) {
      if (!Object.hasOwn(current, key)) {
        queue(key, null)
      }
    }
  })
  const stopBots = subscribeToBotChanges(adoptHostMarks)
  adoptHostMarks()
  return () => {
    stopStore()
    stopBots()
    synced = null
    generation += 1
    pending.clear()
    pruneTries.clear()
    inFlight.clear()
    sendingBots.clear()
    adoptedBots.clear()
    seedingBots.clear()
    settledBots.clear()
    retries.clear()
    pruneRetries.clear()
    sendTimer.cancel()
  }
}
