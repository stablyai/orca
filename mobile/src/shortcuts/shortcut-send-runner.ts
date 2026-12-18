import type { ShortcutSend } from './pending-shortcut-sends'

// A bot that can't start may republish its computer's list on every try, so tries space out.
const FIRST_RETRY_MS = 5_000
const LAST_RETRY_MS = 60_000

export type ShortcutSendOutcome =
  | { kind: 'delivered' }
  | { kind: 'waiting'; reason?: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'maybe-sent' | 'unpaired' | 'too-old' | 'bot-gone' | 'place-unknown' }

/** What a retry waits on: the bot list as last read, and whether its computer is connected. */
export type ShortcutSendReadiness = { listing: unknown; connected: boolean }

type ShortcutSendRunnerPort = {
  pending: () => readonly ShortcutSend[]
  attempt: (send: ShortcutSend, signal: AbortSignal) => Promise<ShortcutSendOutcome>
  readiness: (send: ShortcutSend) => ShortcutSendReadiness
  subscribeReadiness: (send: ShortcutSend, listener: () => void) => () => void
  /** One bot's sends are waiting; called again when another joins them. */
  waiting: (sends: readonly ShortcutSend[], reason: string | undefined) => void
  finish: (send: ShortcutSend, outcome: ShortcutSendOutcome) => void
}

/** Delivers queued sends: each bot's in the order they were made, bots independently of each other. */
export function startShortcutSendRunner(port: ShortcutSendRunnerPort): {
  update: () => void
  stop: () => void
} {
  const stopping = new AbortController()
  const lanes = new Map<string, { waiting: { reason?: string } | null }>()
  const queueOf = (botId: string) => port.pending().filter((send) => send.bot.id === botId)

  const worthRetrying = (
    send: ShortcutSend,
    before: ShortcutSendReadiness,
    relistedDelayMs: number
  ) =>
    new Promise<void>((resolve) => {
      let seen = before
      let due = LAST_RETRY_MS
      const done = () => {
        clearTimeout(timer)
        unsubscribe()
        stopping.signal.removeEventListener('abort', done)
        resolve()
      }
      let timer = setTimeout(done, LAST_RETRY_MS)
      const look = () => {
        const now = port.readiness(send)
        const reconnected = now.connected && !seen.connected
        const relisted = now.listing && now.listing !== seen.listing
        const wait = reconnected ? FIRST_RETRY_MS : relisted ? relistedDelayMs : due
        seen = now
        if (wait < due) {
          due = wait
          clearTimeout(timer)
          timer = setTimeout(done, wait)
        }
      }
      const unsubscribe = port.subscribeReadiness(send, look)
      stopping.signal.addEventListener('abort', done)
      // It may have improved while the failed try was still running.
      look()
    })

  const run = async (botId: string, lane: { waiting: { reason?: string } | null }) => {
    let tries = 0
    let last: string | null = null
    for (let send = queueOf(botId)[0]; send; send = queueOf(botId)[0]) {
      tries = send.id === last ? tries + 1 : 0
      last = send.id
      const before = port.readiness(send)
      const outcome = await port
        .attempt(send, stopping.signal)
        .catch((error: unknown): ShortcutSendOutcome => {
          console.warn('[shortcuts] message not sent', error)
          return { kind: 'waiting' }
        })
      if (outcome.kind !== 'waiting') {
        // Even if stopped: what a computer has taken is done with.
        port.finish(
          send,
          send.triedSessionId && outcome.kind !== 'delivered' ? { kind: 'maybe-sent' } : outcome
        )
      } else if (!stopping.signal.aborted) {
        lane.waiting = outcome
        port.waiting(queueOf(botId), outcome.reason)
        await worthRetrying(send, before, Math.min(FIRST_RETRY_MS * 2 ** tries, LAST_RETRY_MS))
        lane.waiting = null
      }
      if (stopping.signal.aborted) {
        return
      }
    }
    lanes.delete(botId)
  }

  return {
    update: () => {
      for (const botId of new Set(port.pending().map((send) => send.bot.id))) {
        const lane = lanes.get(botId)
        if (lane?.waiting) {
          port.waiting(queueOf(botId), lane.waiting.reason)
        } else if (!lane && !stopping.signal.aborted) {
          const started = { waiting: null }
          lanes.set(botId, started)
          void run(botId, started)
        }
      }
    },
    stop: () => stopping.abort()
  }
}
