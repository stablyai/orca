import type { UsageLimitContinueEnded } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-deps'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { readUsageLimitStall } from './chat-worker-usage-limit-stall-read'
import { sendUsageLimitStall } from './chat-worker-usage-limit-stall-report'
import { openDispatchIds } from './restart-worker-stop-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export function reportUsageLimitContinueEnded(
  outcome: UsageLimitContinueEnded,
  deps: WorkerTurnStopReportDeps
): void {
  try {
    const db = deps.getDb()
    if (!db) {
      return
    }
    const ids =
      outcome.reason === 'disabled'
        ? openDispatchIds(db)
        : chatWorkerDispatches(outcome.sessionId, db).map(({ dispatch }) => dispatch.id)
    for (const id of ids) {
      const stall = readUsageLimitStall(db, id)
      if (
        !stall?.passive ||
        (outcome.reason !== 'disabled' &&
          (stall.turn?.sessionId !== outcome.sessionId ||
            stall.turn.turnItemId !== outcome.turnItemId))
      ) {
        continue
      }
      // The same ID lets either the outcome or the bounded reminder deliver this wake once.
      const sent = sendUsageLimitStall(
        db,
        stall,
        {
          later: undefined,
          remindAt: undefined,
          cancelled: outcome.reason === 'cancelled' ? true : undefined,
          unconfirmed: outcome.reason === 'unconfirmed' ? true : undefined,
          ...(outcome.reason === 'disabled' || outcome.reason === 'failed'
            ? { ended: outcome.reason }
            : {})
        },
        deps
      )
      if (sent) {
        deps.usageLimitStall?.release(id)
      }
    }
  } catch (error) {
    console.warn('[orchestration] reporting a worker usage-limit continue outcome failed', error)
  }
}
