import type { UsageLimitContinueEnded } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-deps'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { readUsageLimitStall, reportedRequestRestIds } from './chat-worker-usage-limit-stall-read'
import { sendUsageLimitStall } from './chat-worker-usage-limit-stall-report'
import { observeWorker } from './worker-presence-report'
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
      'sessionId' in outcome
        ? chatWorkerDispatches(outcome.sessionId, db).map(({ dispatch }) => dispatch.id)
        : reportedRequestRestIds(db)
    for (const id of ids) {
      if (report(db, id, outcome, deps)) {
        deps.usageLimitStall?.release(id)
      }
    }
  } catch (error) {
    console.warn('[orchestration] reporting a worker usage-limit continue outcome failed', error)
  }
}

function report(
  db: OrchestrationDb,
  id: string,
  outcome: UsageLimitContinueEnded,
  deps: WorkerTurnStopReportDeps
): boolean {
  const stall = readUsageLimitStall(db, id)
  if (!stall?.passive || !stall.turn) {
    return false
  }
  if (
    'sessionId' in outcome
      ? stall.turn.sessionId !== outcome.sessionId || stall.turn.turnItemId !== outcome.turnItemId
      : stall.turn.sessionId === outcome.continuingSessionId
  ) {
    return false
  }
  if (outcome.reason === 'continued') {
    observeWorker(db, { kind: 'local', dispatch: stall.dispatch }, { presence: 'working' }, deps)
    return true
  }
  // The same ID lets either the outcome or the bounded reminder deliver this wake once.
  return sendUsageLimitStall(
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
}
