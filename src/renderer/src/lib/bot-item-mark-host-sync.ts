// Activity's marks on bot items live on each bot's host (`itemActivityMarks` on the bot), so the desktop, a
// paired desktop and the phone agree. This window sends its per-item changes there and adopts the host's
// marks as each bot list read lands; hosts without the field keep the marks on this device only.
import { useAppStore } from '@/store'
import { callBotRpc } from '@/lib/bot-hosts'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  botItemActivityMarkKey,
  botItemMarkKeysByBot,
  sameBotItemActivityMark as sameMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'

type Marks = Readonly<Record<string, BotItemActivityMark>>
type BotOnHost = Pick<Bot, 'id' | 'hostId'>

const SEND_DEBOUNCE_MS = 100
const RETRY_MAX_MS = 60_000
const MARK_METHOD = 'bots.items.owner.mark'

/** The marks this window last sent or adopted, so an adopted change is never sent back. */
let synced: Marks | null = null
/** Sends per key not yet answered: a bot list read from before the send must not undo them. */
const inFlight = new Map<string, number>()
const sendingBots = new Set<string>()
/** True while host marks are being adopted, so the store change they cause is not sent back. */
let adopting = false
let retryDelayMs = 0
/** Bumped on stop: a send answered after it must not requeue or reschedule anything. */
let generation = 0
const pending = new Map<
  string,
  { bot: BotOnHost; marks: Record<string, BotItemActivityMark | null> }
>()
/** Bot hosts that answered method_not_found; they keep marks on each device as before. */
const unsupportedHosts = new Set<string>()
let sendTimer: ReturnType<typeof setTimeout> | null = null
/** Bots adopted once since start: the first adoption sends local marks the host lacks instead of dropping them. */
const adoptedBots = new Set<string>()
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
  sendTimer ??= setTimeout(flush, SEND_DEBOUNCE_MS)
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
  retryDelayMs = Math.min(RETRY_MAX_MS, Math.max(1_000, retryDelayMs * 2))
  if (sendTimer === null) {
    sendTimer = setTimeout(flush, retryDelayMs)
  }
}

function flush(): void {
  sendTimer = null
  for (const [botKey, { bot, marks }] of pending) {
    if (sendingBots.has(botKey)) {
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
    const sends: Promise<void>[] = []
    for (let start = 0; start < uids.length; start += BOT_ITEM_ACTIVITY_MARKS_PER_CALL) {
      const part = Object.fromEntries(
        uids.slice(start, start + BOT_ITEM_ACTIVITY_MARKS_PER_CALL).map((uid) => [uid, marks[uid]])
      )
      sends.push(
        callBotRpc(bot, MARK_METHOD, { botId: bot.id, marks: part }, { background: true })
          .then(() => {
            if (sentIn === generation) {
              retryDelayMs = 0
            }
          })
          .catch((error: unknown) => {
            if (sentIn !== generation) {
              return
            }
            if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
              unsupportedHosts.add(bot.hostId)
            } else {
              console.warn(
                '[bots] items: saving Activity marks on the host failed; retrying',
                error
              )
              requeue(bot, part)
            }
          })
      )
    }
    void Promise.all(sends).finally(() => {
      if (sentIn === generation) {
        keys.forEach(release)
        sendingBots.delete(botKey)
        if (pending.size > 0 && sendTimer === null) {
          sendTimer = setTimeout(flush, SEND_DEBOUNCE_MS)
        }
      }
      void endUpdate()
    })
  }
}

/** Adopts each bot's host marks for its items; a key this window is still sending keeps its own value. */
function adoptHostMarks(): void {
  const state = useAppStore.getState()
  // Before hydration the store holds none of this device's marks yet.
  if (!state.persistedUIReady) {
    return
  }
  const current = state.botItemActivityMarks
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
    const first = !adoptedBots.has(botKey)
    adoptedBots.add(botKey)
    let held = false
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
      } else if (first) {
        // A mark made while this device was off or before the host kept marks: the host has nothing newer.
        queue(key, current[key])
        held = true
      } else {
        patch[key] = null
      }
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
        queueMicrotask(adoptHostMarks)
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
    settledBots.clear()
    retryDelayMs = 0
    if (sendTimer !== null) {
      clearTimeout(sendTimer)
      sendTimer = null
    }
  }
}
