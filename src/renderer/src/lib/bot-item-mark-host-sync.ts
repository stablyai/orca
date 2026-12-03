// Activity's marks on bot items live on each bot's host (`itemActivityMarks` on the bot), so the desktop, a
// paired desktop and the phone agree. This window sends its per-item changes there and adopts the host's
// marks as each bot list read lands; hosts without the field keep the marks on this device only.
import { useAppStore } from '@/store'
import { readBotHostState, readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { createDeadlineTimer, createHostRetryBackoff } from '@/lib/send-retry-scheduling'
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  botItemActivityMarkKey,
  botItemMarkKeysByBot,
  sameBotItemActivityMark as sameMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import {
  answeredMarksPatch,
  clearAnswerHolds,
  isAnswerHeld,
  sendBotItemMarks,
  type BotMarkAnswer
} from './bot-item-mark-host-rpc'
import { activityMarkSeedKey } from '../../../shared/agent-status/activity-marks/activity-mark-seeds'

type Marks = Readonly<Record<string, BotItemActivityMark>>
type BotOnHost = Pick<Bot, 'id' | 'hostId'>

const SEND_DEBOUNCE_MS = 100

/** The marks this window last sent or adopted, so an adopted change is never sent back. */
let synced: Marks | null = null
/** Sends per key not yet answered: a bot list read from before the send must not undo them. */
const inFlight = new Map<string, number>()
const sendingBots = new Set<string>()
/** True while host marks are being adopted, so the store change they cause is not sent back. */
let adopting = false
const retries = createHostRetryBackoff()
/** Bumped on stop: a send answered after it must not requeue or reschedule anything. */
let generation = 0
const pending = new Map<
  string,
  { bot: BotOnHost; marks: Record<string, BotItemActivityMark | null> }
>()
/** Bot hosts that answered method_not_found; they keep marks on each device as before. */
const unsupportedHosts = new Set<string>()
const sendTimer = createDeadlineTimer(() => flush())
const scheduleFlush = sendTimer.scheduleBy
/** Bots adopted once since start: an unseeded bot's local-only marks are sent at most once a run. */
const adoptedBots = new Set<string>()
/** Unseeded bots whose local-only marks are on their way; seeded once a send of the bot succeeds. */
const seedingBots = new Set<string>()
/** Per bot, the host marks and local map last adopted with nothing held back, so an unchanged bot is skipped. */
const settledBots = new Map<string, { hostMarks: Marks; local: Marks }>()

function splitKey(key: string): { hostId: string; botId: string; uid: string } | null {
  const [hostId, botId, uid] = key.split('\u0000')
  return hostId && botId && uid ? { hostId, botId, uid } : null
}

function pendingEntry(hostId: string, botId: string) {
  const botKey = `${hostId}\u0000${botId}`
  let entry = pending.get(botKey)
  if (!entry) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostId is the bot's own host id, split from a key built from it.
    entry = { bot: { id: botId, hostId: hostId as Bot['hostId'] }, marks: {} }
    pending.set(botKey, entry)
  }
  return entry
}

function queue(key: string, mark: BotItemActivityMark | null): void {
  const parts = splitKey(key)
  if (!parts || unsupportedHosts.has(parts.hostId)) {
    return
  }
  pendingEntry(parts.hostId, parts.botId).marks[parts.uid] = mark
  scheduleFlush(Date.now() + SEND_DEBOUNCE_MS)
}

/** A key stays this window's while an edit for it is queued or a send of it is unanswered. */
function isProtected(key: string): boolean {
  if (inFlight.has(key)) {
    return true
  }
  const parts = splitKey(key)
  if (!parts) {
    return false
  }
  const entry = pending.get(`${parts.hostId}\u0000${parts.botId}`)
  return entry !== undefined && Object.hasOwn(entry.marks, parts.uid)
}

function release(key: string): void {
  const count = inFlight.get(key) ?? 0
  if (count <= 1) {
    inFlight.delete(key)
  } else {
    inFlight.set(key, count - 1)
  }
}

/** A failed send goes back in the queue, unless a newer edit of the same item is already there. */
function requeue(bot: BotOnHost, marks: Record<string, BotItemActivityMark | null>): void {
  const entry = pendingEntry(bot.hostId, bot.id)
  for (const [uid, mark] of Object.entries(marks)) {
    if (!Object.hasOwn(entry.marks, uid)) {
      entry.marks[uid] = mark
    }
  }
  const at = retries.fail(bot.hostId)
  // An offline host is retried when its bots are next read (adoptHostMarks), not on a timer.
  if (readBotHostState(bot.hostId) !== 'offline') {
    scheduleFlush(at)
  }
}

function flush(): void {
  const now = Date.now()
  let nextRetryAt: number | null = null
  for (const [botKey, { bot, marks }] of pending) {
    // An offline host's marks wait in the queue for its next read.
    if (sendingBots.has(botKey) || readBotHostState(bot.hostId) === 'offline') {
      continue
    }
    // A host backing off waits for its own deadline; other hosts' marks still go now.
    const retryAt = retries.dueAt(bot.hostId)
    if (retryAt > now) {
      nextRetryAt = Math.min(nextRetryAt ?? retryAt, retryAt)
      continue
    }
    pending.delete(botKey)
    if (unsupportedHosts.has(bot.hostId)) {
      continue
    }
    sendingBots.add(botKey)
    const sentIn = generation
    // Bot list reads begun before this send are dropped, and the host is read again once it lands, so a
    // mark another device moved meanwhile is adopted from fresh state rather than a list older than the send.
    const endUpdate = beginBotHostUpdate(bot.hostId)
    const uids = Object.keys(marks)
    const keys = uids.map((uid) => botItemActivityMarkKey(bot.hostId, bot.id, uid))
    keys.forEach((key) => inFlight.set(key, (inFlight.get(key) ?? 0) + 1))
    const answers: (BotMarkAnswer | null)[] = []
    const sends: Promise<boolean>[] = []
    for (let start = 0; start < uids.length; start += BOT_ITEM_ACTIVITY_MARKS_PER_CALL) {
      const part = Object.fromEntries(
        uids.slice(start, start + BOT_ITEM_ACTIVITY_MARKS_PER_CALL).map((uid) => [uid, marks[uid]])
      )
      sends.push(
        sendBotItemMarks(bot, part).then((outcome) => {
          if (sentIn === generation) {
            if (outcome.kind === 'answered') {
              retries.succeed(bot.hostId)
              answers.push(outcome.answer)
            } else if (outcome.kind === 'unsupported') {
              unsupportedHosts.add(bot.hostId)
            } else if (outcome.kind === 'failed') {
              requeue(bot, part)
            }
          }
          return outcome.kind === 'answered'
        })
      )
    }
    void Promise.all(sends).then((results) => {
      if (sentIn === generation) {
        if (seedingBots.has(botKey) && results.every(Boolean)) {
          seedingBots.delete(botKey)
          useAppStore.getState().addActivityMarkSeed(activityMarkSeedKey('bot', botKey))
        }
        keys.forEach(release)
        sendingBots.delete(botKey)
        // Once a send lands, the host's merge of what it carried (see `answeredMarksPatch`).
        const current = useAppStore.getState().botItemActivityMarks
        applyAdopted(answeredMarksPatch(bot, answers, { current, isProtected }))
        if (pending.size > 0) {
          scheduleFlush(Date.now() + SEND_DEBOUNCE_MS)
        }
      }
      // The read after the send ends the answers' holds: take the list again, which may say the same.
      void endUpdate().then(() => sentIn === generation && adoptHostMarks())
    })
  }
  if (nextRetryAt !== null) {
    scheduleFlush(nextRetryAt)
  }
}

/** Applies host marks to the store without sending them back. */
function applyAdopted(patch: Record<string, BotItemActivityMark | null>): void {
  if (Object.keys(patch).length === 0) {
    return
  }
  const before = useAppStore.getState().botItemActivityMarks
  adopting = true
  try {
    useAppStore.getState().applyBotItemActivityMarks(patch)
  } finally {
    adopting = false
  }
  synced = useAppStore.getState().botItemActivityMarks
  // Settled against the map as applied: the store's cap may evict, which must not unsettle every bot.
  for (const entry of settledBots.values()) {
    if (entry.local === before) {
      entry.local = synced
    }
  }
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
      if (isProtected(key) || isAnswerHeld(key, bot.hostId, mark)) {
        held = true
      } else if (!sameMark(current[key], mark)) {
        patch[key] = mark
      }
    }
    for (const key of keysByBot.get(botKey) ?? []) {
      if (Object.hasOwn(hostMarks, key.slice(prefix.length))) {
        continue
      }
      if (isProtected(key) || isAnswerHeld(key, bot.hostId, undefined)) {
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
  applyAdopted(patch)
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
    inFlight.clear()
    sendingBots.clear()
    adoptedBots.clear()
    seedingBots.clear()
    settledBots.clear()
    clearAnswerHolds()
    retries.clear()
    sendTimer.cancel()
  }
}
