import type { RecoveryDismissal } from '../../../runtime/agent-session/records/agent-session-recovery-capsule-entries'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { RestartStartRetry } from './structured-agent-session-restart-start-retry'

export function createRetryWaves(
  pending: Map<string, RestartStartRetry>,
  retry: (wave: ReadonlyMap<string, RestartStartRetry>) => Promise<unknown>,
  cancel: (id: string) => void,
  logger: StructuredAgentSessionLogger
) {
  let dismissal: Promise<void> | undefined
  return {
    dismissal: () => dismissal,
    dismissing(write: Promise<RecoveryDismissal>) {
      const settled = write.then((result) => {
        for (const { sessionId, teardownId } of result.removed ?? []) {
          if (pending.get(sessionId)?.teardownId === teardownId) {
            cancel(sessionId)
          }
        }
        return result
      })
      const gate = settled
        .then(
          () => {},
          () => {}
        )
        .finally(() => {
          if (dismissal === gate) {
            dismissal = undefined
          }
        })
      dismissal = gate
      return settled
    },
    started(id: string) {
      const ticket = pending.get(id)
      if (ticket?.withdraw) {
        ticket.result.resolve(true)
        cancel(id)
      }
    },
    schedule(wave: Map<string, RestartStartRetry>, delay: number) {
      let released: Promise<void> | undefined
      const timer = setTimeout(() => {
        released = retry(wave).then(
          () => {},
          () => {
            logger.warn('retrying a restart batch failed', { scope: 'restart-start-retry' })
          }
        )
      }, delay)
      timer.unref?.()
      for (const [id, ticket] of wave) {
        ticket.withdraw = () => {
          if (!released) {
            wave.delete(id)
            if (!wave.size) {
              clearTimeout(timer)
            }
          }
          return released
        }
        pending.set(id, ticket)
      }
    }
  }
}
