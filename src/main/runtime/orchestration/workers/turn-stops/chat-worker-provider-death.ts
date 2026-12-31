import type { StructuredAgentSessionIdleDeath } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { readUsageLimitStall } from './chat-worker-usage-limit-stall-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { observeWorker } from './worker-presence-report'
import {
  isWorkerStartOrStopUndecided,
  observeWorkerEnd,
  type WorkerEnd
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

function endChatWorker(
  db: OrchestrationDb,
  runtimeId: string,
  dispatch: DispatchContextRow,
  end: Omit<WorkerEnd, 'options'>,
  deps: WorkerTurnStopReportDeps,
  terminationReason?: 'operator_close'
): void {
  const options = { workerProcessExited: true, terminationReason }
  observeWorkerEnd(db, runtimeId, dispatch, { ...end, options }, deps)
}

/** An earlier run's stop of this chat worker, settled by the proven exit of its agent. */
export function settleStoppedChatWorker(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  runtimeId: string,
  deps: WorkerTurnStopReportDeps
): void {
  const { assignee_handle: from, process_incarnation: fence } = dispatch
  if (!from || !fence) {
    return
  }
  const error = 'worker was stopped'
  const gone = { reason: 'exited' as const, cause: error, lastOutput: undefined }
  const end = { fence, from, error, processExited: true, processDeathCertified: true, gone }
  endChatWorker(db, runtimeId, dispatch, end, deps)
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
      endChatWorker(
        db,
        runtimeId,
        dispatch,
        {
          fence: `${closed.sessionId}:${closed.fence}`,
          from,
          error: "The worker's chat was closed in Orca",
          // A worker-stop in flight settles its own stop once its close returns.
          processExited: false,
          gone: {
            reason: 'lost',
            closedBy: 'user',
            cause: 'the user closed its chat',
            lastOutput: undefined
          }
        },
        deps,
        'operator_close'
      )
    }
  } catch (error) {
    console.warn('[orchestration] chat worker close report failed', closed.sessionId, error)
  }
}
