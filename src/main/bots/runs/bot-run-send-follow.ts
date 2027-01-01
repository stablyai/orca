// A run's turn watch follows its queued prompt when a replaced Home Chat carries it to the new one.
import type { QueuedMessageRow } from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { BotRunSend, BotTurnEnd, BotTurnWatch } from './bot-run-turn-watch'

/** Each host's sends being followed, with how to restart the follow in the send's new session. */
const following = new WeakMap<object, Map<BotRunSend, () => void>>()

/** Points the runs following a queued card at its copy, carried from `from` to `to`. */
export function moveBotRunSends(
  host: object,
  card: Pick<QueuedMessageRow, 'messageId' | 'fingerprint' | 'body'>,
  from: string,
  to: string
): void {
  for (const [send, restart] of following.get(host) ?? []) {
    if (send.sessionId === from && send.clientMessageId === card.messageId) {
      // Only rebase the original body. A prior edit must still fail the handoff's fingerprint check.
      if (send.fingerprint === card.fingerprint) {
        send.fingerprint = agentSessionSendBodyFingerprint(to, card.body)
      }
      send.sessionId = to
      restart()
    }
  }
}

/** A move replaces the whole session subscription, so late reads from the old journal cannot settle it. */
export function followCarriedSend(host: object, start: () => BotTurnWatch): BotTurnWatch {
  let current = start()
  let forget = (): void => {}
  return {
    dispose: () => {
      forget()
      current.dispose()
    },
    next: (send, includeClaudeUsage) => {
      const sends = following.get(host) ?? new Map<BotRunSend, () => void>()
      following.set(host, sends)
      forget = () => sends.delete(send)
      const done = Promise.withResolvers<BotTurnEnd>()
      // Unregistered as it settles, so a later move cannot restart a watch nothing disposes.
      const settle = (watch: BotTurnWatch, end: () => void): void => {
        if (watch === current) {
          sends.delete(send)
          end()
        }
      }
      const observe = (watch: BotTurnWatch): void => {
        const result = includeClaudeUsage ? watch.next({ ...send }, true) : watch.next({ ...send })
        void result.then(
          (end) => settle(watch, () => done.resolve(end)),
          (error: unknown) => settle(watch, () => done.reject(error))
        )
      }
      sends.set(send, () => {
        current.dispose()
        current = start()
        observe(current)
      })
      observe(current)
      return done.promise
    }
  }
}
