import type { StructuredAgentSessionIdleDeath } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { readUsageLimitStall } from './chat-worker-usage-limit-stall-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { observeWorker } from './worker-presence-report'
import {
  isWorkerStartOrStopUndecided,
  observeWorkerEnd
} from '../lifecycle/worker-exit-observation'

/** A chat worker's provider died with no turn running: nothing else tells its coordinator. */
export function reportChatWorkerProviderDeath(
  death: StructuredAgentSessionIdleDeath,
  deps: WorkerTurnStopReportDeps
): void {
  try {
    const db = deps.getDb()
    if (!db) {
      return
    }
    for (const { dispatch, from } of chatWorkerDispatches(death.sessionId, db)) {
      if (isWorkerStartOrStopUndecided(db.getWorkerDispatch(dispatch.id)?.state)) {
        deps.usageLimitStall?.release(dispatch.id)
        continue
      }
      reportChatWorkerExit(db, { kind: 'local', dispatch }, from, death, deps, true)
    }
  } catch (error) {
    console.warn('[orchestration] chat worker exit report failed', death.sessionId, error)
  }
}

export function reportChatWorkerExit(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  from: string,
  death: StructuredAgentSessionIdleDeath & { moveTurn?: string },
  deps: WorkerTurnStopReportDeps,
  restartsOnMail = false
) {
  const dispatchId = workerTurnStopDispatchId(target)
  const stored = observeWorker(
    db,
    target,
    {
      presence: 'gone',
      fence: death.moveTurn
        ? `interrupted:${death.sessionId}:${death.moveTurn}`
        : `${death.sessionId}:${death.fence}`,
      legacyStopKey: `exit:${death.sessionId}:${death.fence}`,
      keepUsageLimitDeadline: readUsageLimitStall(db, dispatchId) !== null,
      gone: {
        from,
        reason: 'exited',
        ...(death.reason ? { cause: death.reason } : {}),
        ...(restartsOnMail ? { restartsOnMail: true } : {}),
        lastOutput: undefined
      }
    },
    deps
  )
  if (stored) {
    deps.usageLimitStall?.release(dispatchId)
  }
}

/** A person closed a running chat worker: like a closed terminal worker, its Dispatch fails and its
 *  coordinator hears that it is gone, since the worker never reports for itself. */
export function reportChatWorkerClosedByUser(
  closed: { sessionId: string; fence: number },
  runtimeId: string,
  deps: WorkerTurnStopReportDeps
): void {
  try {
    const db = deps.getDb()
    if (!db) {
      return
    }
    for (const { dispatch, from } of chatWorkerDispatches(closed.sessionId, db)) {
      observeWorkerEnd(
        db,
        runtimeId,
        dispatch,
        {
          fence: `${closed.sessionId}:${closed.fence}`,
          from,
          error: "The worker's chat was closed in Orca",
          options: { workerProcessExited: true, terminationReason: 'operator_close' },
          // A worker-stop in flight settles its own stop once its close returns.
          processExited: false,
          gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
        },
        deps
      )
    }
  } catch (error) {
    console.warn('[orchestration] chat worker close report failed', closed.sessionId, error)
  }
}
