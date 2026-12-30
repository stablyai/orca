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
      if (isWorkerStartOrStopUndecided(db.workerDispatches.getWorkerDispatch(dispatch.id)?.state)) {
        deps.usageLimitStall?.release(dispatch.id)
        continue
      }
      reportChatWorkerStop(db, { kind: 'local', dispatch }, from, death, deps, true)
    }
  } catch (error) {
    console.warn('[orchestration] chat worker exit report failed', death.sessionId, error)
  }
}

function interruptedChatWorker(from: string, sessionId: string, turnId: string) {
  const fence = `interrupted:${sessionId}:${turnId}`
  return {
    presence: 'at-rest',
    fence,
    legacyStopKey: fence,
    rest: { from, reason: 'interrupted', lastOutput: undefined }
  } as const
}

export function reportChatWorkerStop(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  from: string,
  stop:
    | (StructuredAgentSessionIdleDeath & { moveTurn?: string })
    | { sessionId: string; interruptedTurn: string },
  deps: WorkerTurnStopReportDeps,
  restartsOnMail = false
) {
  const dispatchId = workerTurnStopDispatchId(target)
  const stored = observeWorker(
    db,
    target,
    'interruptedTurn' in stop
      ? interruptedChatWorker(from, stop.sessionId, stop.interruptedTurn)
      : {
          presence: 'gone',
          fence: stop.moveTurn
            ? `interrupted:${stop.sessionId}:${stop.moveTurn}`
            : `${stop.sessionId}:${stop.fence}`,
          legacyStopKey: `exit:${stop.sessionId}:${stop.fence}`,
          keepUsageLimitDeadline: readUsageLimitStall(db, dispatchId) !== null,
          gone: {
            from,
            reason: 'exited',
            ...(stop.reason ? { cause: stop.reason } : {}),
            ...(restartsOnMail ? { restartsOnMail: true } : {}),
            lastOutput: undefined
          }
        },
    deps
  )
  if (stored && !('interruptedTurn' in stop)) {
    deps.usageLimitStall?.release(dispatchId)
  }
}

/** A person closed a running chat worker: like a closed terminal worker, its Dispatch fails and its
 *  coordinator hears that it is gone, since the worker never reports for itself. */
export function reportChatWorkerClosedByUser(
  closed: { sessionId: string; fence: number; dispatchId?: string },
  runtimeId: string,
  deps: WorkerTurnStopReportDeps
): void {
  try {
    const db = deps.getDb()
    if (!db) {
      return
    }
    for (const { dispatch, from } of chatWorkerDispatches(closed.sessionId, db)) {
      if (
        closed.dispatchId !== undefined &&
        (dispatch.id !== closed.dispatchId || dispatch.assignee_handle !== from)
      ) {
        continue
      }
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
          gone: {
            reason: 'lost',
            closedBy: 'user',
            cause: 'the user closed its chat',
            lastOutput: undefined
          }
        },
        deps
      )
    }
  } catch (error) {
    console.warn('[orchestration] chat worker close report failed', closed.sessionId, error)
  }
}
