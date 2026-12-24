import { subscribeHostBots } from '../bots/core/host-bot-store'
import {
  attemptShortcutSend,
  listedBotsOf,
  type ShortcutSendApp,
  type ShortcutSendOutcome
} from './attempt-shortcut-send'
import {
  finishShortcutSend,
  pendingShortcutSends,
  subscribeShortcutSends,
  type ShortcutSend
} from './pending-shortcut-sends'

// A bot that can't start may republish its computer's list on every try, so tries space out.
const FIRST_RETRY_MS = 5_000
const LAST_RETRY_MS = 60_000

// What the computer itself says became of it; anything else leaves an earlier try in doubt.
const SETTLED: ReadonlySet<ShortcutSendOutcome['kind']> = new Set([
  'delivered',
  'withdrawn',
  'rejected'
])

type ShortcutSendRunnerApp = ShortcutSendApp & {
  isConnected: (pairedHostId: string) => boolean
  subscribeHost: (pairedHostId: string, listener: () => void) => () => void
  /** One bot's sends are waiting; called again when another joins them. */
  waiting: (sends: readonly ShortcutSend[], reason: string | undefined) => void
  finished: (send: ShortcutSend, outcome: ShortcutSendOutcome) => void
}

/** Delivers queued sends: each bot's in the order they were made, bots independently of each other. */
export function startShortcutSendRunner(app: ShortcutSendRunnerApp): () => void {
  const stopping = new AbortController()
  const lanes = new Map<string, { waiting: { reason?: string } | null }>()
  const queueOf = (botId: string) => pendingShortcutSends().filter((send) => send.bot.id === botId)
  const readiness = (send: ShortcutSend) => ({
    listing: listedBotsOf(send),
    connected: app.isConnected(send.bot.pairedHostId)
  })

  const worthRetrying = (
    send: ShortcutSend,
    before: ReturnType<typeof readiness>,
    relistedDelayMs: number
  ) =>
    new Promise<void>((resolve) => {
      let seen = before
      let due = LAST_RETRY_MS
      const done = () => {
        clearTimeout(timer)
        unsubscribeBots()
        unsubscribeHost()
        stopping.signal.removeEventListener('abort', done)
        resolve()
      }
      let timer = setTimeout(done, LAST_RETRY_MS)
      const look = () => {
        const now = readiness(send)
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
      const unsubscribeBots = subscribeHostBots(look)
      const unsubscribeHost = app.subscribeHost(send.bot.pairedHostId, look)
      stopping.signal.addEventListener('abort', done)
      // It may have improved while the failed try was still running.
      look()
    })

  // Told only once its end is saved: a restart reads an unsaved one as never decided.
  const savedAsFinished = async (id: string): Promise<boolean> => {
    if (finishShortcutSend(id)) {
      return true
    }
    if (stopping.signal.aborted) {
      return false
    }
    return new Promise<boolean>((resolve) => {
      let trying = false
      const done = (saved: boolean) => {
        clearInterval(timer)
        unsubscribe()
        stopping.signal.removeEventListener('abort', stopped)
        resolve(saved)
      }
      const attempt = () => {
        if (trying) {
          return
        }
        trying = true
        const saved = finishShortcutSend(id)
        trying = false
        if (saved) {
          done(true)
        }
      }
      const stopped = () => done(false)
      const timer = setInterval(attempt, FIRST_RETRY_MS)
      const unsubscribe = subscribeShortcutSends(attempt)
      stopping.signal.addEventListener('abort', stopped)
    })
  }

  const run = async (botId: string, lane: { waiting: { reason?: string } | null }) => {
    let tries = 0
    let last: string | null = null
    for (let send = queueOf(botId)[0]; send; send = queueOf(botId)[0]) {
      tries = send.id === last ? tries + 1 : 0
      last = send.id
      const before = readiness(send)
      const outcome = await attemptShortcutSend(send, stopping.signal, app).catch(
        (error: unknown): ShortcutSendOutcome => {
          console.warn('[shortcuts] message not sent', error)
          return { kind: 'waiting' }
        }
      )
      if (outcome.kind !== 'waiting') {
        // Even if stopped: what a computer has taken is done with.
        if (await savedAsFinished(send.id)) {
          const known = SETTLED.has(outcome.kind)
          app.finished(send, send.triedSessionId && !known ? { kind: 'maybe-sent' } : outcome)
        }
      } else if (!stopping.signal.aborted) {
        lane.waiting = outcome
        app.waiting(queueOf(botId), outcome.reason)
        await worthRetrying(send, before, Math.min(FIRST_RETRY_MS * 2 ** tries, LAST_RETRY_MS))
        lane.waiting = null
      }
      if (stopping.signal.aborted) {
        return
      }
    }
    lanes.delete(botId)
  }

  const update = () => {
    for (const botId of new Set(pendingShortcutSends().map((send) => send.bot.id))) {
      const lane = lanes.get(botId)
      if (lane?.waiting) {
        app.waiting(queueOf(botId), lane.waiting.reason)
      } else if (!lane && !stopping.signal.aborted) {
        const started = { waiting: null }
        lanes.set(botId, started)
        void run(botId, started)
      }
    }
  }
  const unsubscribe = subscribeShortcutSends(update)
  update()
  return () => {
    unsubscribe()
    stopping.abort()
  }
}
