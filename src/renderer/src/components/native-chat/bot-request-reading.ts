// Orca's reading of a sent bot request (its outcome, answer and the chat it went to), shared by the
// request's own row and its turn's handoff tracker so both draw the same state from one read.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { callBotRpc, type BotOnHost } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import {
  botRequestCardRereads,
  type BotRequestCardReading
} from '../../../../shared/bots/bot-request-card'
import { foldBotRequestMail } from './bot-request-folded-mail'

const NO_READING: BotRequestCardReading = { outcome: null, answer: null, mailIds: [] }

const readings = new Map<string, BotRequestCardReading>()
/** Keys being read; true when a change asked for another read while one was out. */
const reading = new Map<string, boolean>()
const holders = new Map<string, number>()
const listeners = new Set<() => void>()

function keyOf(hostId: BotOnHost['hostId'], messageId: string): string {
  return `${hostId}\n${messageId}`
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function read(hostId: BotOnHost['hostId'], messageId: string): void {
  const key = keyOf(hostId, messageId)
  if (reading.has(key)) {
    reading.set(key, true)
    return
  }
  reading.set(key, false)
  void callBotRpc<BotRequestCardReading>({ hostId }, 'bots.request.outcome', { messageId })
    .then((result) => {
      foldBotRequestMail(result.mailIds ?? [])
      if (holders.has(key)) {
        readings.set(key, result)
        for (const listener of listeners) {
          listener()
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      const again = reading.get(key)
      reading.delete(key)
      if (again && holders.has(key)) {
        read(hostId, messageId)
      }
    })
}

function hold(key: string): () => void {
  holders.set(key, (holders.get(key) ?? 0) + 1)
  return () => {
    const left = (holders.get(key) ?? 1) - 1
    if (left > 0) {
      holders.set(key, left)
      return
    }
    // Nothing draws it now; the next row to mount reads it again, as each row always has.
    holders.delete(key)
    readings.delete(key)
  }
}

/** How a sent request stands, reread as the asked bot's chat changes; nothing to read for a
 *  request Orca refused to send. */
export function useBotRequestReading(
  bot: BotOnHost & Pick<Bot, 'paused' | 'chatSessionId'>,
  messageId: string | undefined,
  /** The asked bot's workspace activity: a change means an answer may have landed. */
  activity: string,
  sentAt: number | null
): BotRequestCardReading {
  const { hostId } = bot
  const key = messageId ? keyOf(hostId, messageId) : null
  const current = useSyncExternalStore(subscribe, () =>
    key ? (readings.get(key) ?? NO_READING) : NO_READING
  )
  useEffect(() => (key ? hold(key) : undefined), [key])
  const settled = current.outcome !== null
  // Each reader reads once as it mounts, as another may hold a reading from before a late answer.
  const mounting = useRef(true)
  useEffect(() => {
    const fresh = mounting.current
    mounting.current = false
    if (!messageId || !(fresh || botRequestCardRereads(settled, sentAt, Date.now()))) {
      return
    }
    read(hostId, messageId)
  }, [hostId, messageId, settled, sentAt, activity, bot.paused, bot.chatSessionId])
  return current
}
