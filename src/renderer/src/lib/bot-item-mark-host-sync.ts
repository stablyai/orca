// Activity's marks on bot items live on each bot's host (`itemActivityMarks` on the bot), so the desktop, a
// paired desktop and the phone agree. This window sends its per-item changes there and adopts the host's
// marks as each bot list read lands; hosts without the field keep the marks on this device only.
import { useAppStore } from '@/store'
import { callBotRpc } from '@/lib/bot-hosts'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../shared/bot-types'
import {
  botItemActivityMarkKey,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'

type Marks = Readonly<Record<string, BotItemActivityMark>>
type BotOnHost = Pick<Bot, 'id' | 'hostId'>

const SEND_DEBOUNCE_MS = 100
const MARK_METHOD = 'bots.items.owner.mark'

/** The marks this window last sent or adopted, so an adopted change is never sent back. */
let synced: Marks | null = null
/** Keys sent and not yet answered: a bot list read from before the send must not undo them. */
const inFlight = new Set<string>()
const pending = new Map<
  string,
  { bot: BotOnHost; marks: Record<string, BotItemActivityMark | null> }
>()
/** Bot hosts that answered method_not_found; they keep marks on each device as before. */
const unsupportedHosts = new Set<string>()
let sendTimer: ReturnType<typeof setTimeout> | null = null

function splitKey(key: string): { hostId: string; botId: string; uid: string } | null {
  const [hostId, botId, uid] = key.split('\u0000')
  return hostId && botId && uid ? { hostId, botId, uid } : null
}

function queue(key: string, mark: BotItemActivityMark | null): void {
  const parts = splitKey(key)
  if (!parts || unsupportedHosts.has(parts.hostId)) {
    return
  }
  const botKey = `${parts.hostId}\u0000${parts.botId}`
  let entry = pending.get(botKey)
  if (!entry) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostId is the bot's own host id, split from a key built from it.
    entry = { bot: { id: parts.botId, hostId: parts.hostId as Bot['hostId'] }, marks: {} }
    pending.set(botKey, entry)
  }
  entry.marks[parts.uid] = mark
  inFlight.add(key)
  sendTimer ??= setTimeout(flush, SEND_DEBOUNCE_MS)
}

function flush(): void {
  sendTimer = null
  const batches = [...pending.values()]
  pending.clear()
  for (const { bot, marks } of batches) {
    const keys = Object.keys(marks).map((uid) => botItemActivityMarkKey(bot.hostId, bot.id, uid))
    callBotRpc(bot, MARK_METHOD, { botId: bot.id, marks }, { background: true })
      .catch((error: unknown) => {
        if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
          unsupportedHosts.add(bot.hostId)
        } else {
          console.warn('[bots] items: saving Activity marks on the host failed', error)
        }
      })
      .finally(() => keys.forEach((key) => inFlight.delete(key)))
  }
}

/** Adopts each bot's host marks for its items; a key this window is still sending keeps its own value. */
function adoptHostMarks(): void {
  const current = useAppStore.getState().botItemActivityMarks
  const patch: Record<string, BotItemActivityMark | null> = {}
  for (const bot of readBots()) {
    const hostMarks = bot.itemActivityMarks
    if (hostMarks === undefined) {
      continue
    }
    const prefix = botItemActivityMarkKey(bot.hostId, bot.id, '')
    for (const [uid, mark] of Object.entries(hostMarks)) {
      const key = prefix + uid
      if (!inFlight.has(key) && !sameMark(current[key], mark)) {
        patch[key] = mark
      }
    }
    for (const key of Object.keys(current)) {
      if (
        key.startsWith(prefix) &&
        !inFlight.has(key) &&
        !Object.hasOwn(hostMarks, key.slice(prefix.length))
      ) {
        patch[key] = null
      }
    }
  }
  if (Object.keys(patch).length === 0) {
    return
  }
  useAppStore.getState().applyBotItemActivityMarks(patch)
  synced = useAppStore.getState().botItemActivityMarks
}

function sameMark(a: BotItemActivityMark | undefined, b: BotItemActivityMark | undefined): boolean {
  return a?.seen === b?.seen && a?.cleared === b?.cleared && a?.unread === b?.unread
}

/** Starts syncing bot-item marks with each bot's host; returns the stop. */
export function startBotItemMarkHostSync(): () => void {
  synced = useAppStore.getState().botItemActivityMarks
  const stopStore = useAppStore.subscribe((state) => {
    const current = state.botItemActivityMarks
    if (current === synced) {
      return
    }
    const previous = synced ?? {}
    synced = current
    for (const [key, mark] of Object.entries(current)) {
      if (!sameMark(previous[key], mark)) {
        queue(key, mark)
      }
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
    pending.clear()
    if (sendTimer !== null) {
      clearTimeout(sendTimer)
      sendTimer = null
    }
  }
}
