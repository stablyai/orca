import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'
import { isStopStrandedByAnotherRuntime } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import { isUserKeptWorkerTerminalOwner } from '../../db/worker-terminal/worker-terminal-user-keep'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { settleStoppedChatWorker } from './chat-worker-provider-death'
import type { RestartWorkerChats } from './interrupted-chat-worker'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

type LeftStopDeps = {
  runtimeId?: string
  db: OrchestrationDb
  reportDeps: WorkerTurnStopReportDeps
  chats: RestartWorkerChats | null
  resuming?: (dispatchId: string) => boolean
}

export function sameAssignee(current: DispatchContextRow, seen: DispatchContextRow): boolean {
  return (
    current.assignee_handle === seen.assignee_handle &&
    current.assignee_pane_key === seen.assignee_pane_key &&
    current.process_incarnation === seen.process_incarnation &&
    current.assignee_orca_session_id === seen.assignee_orca_session_id
  )
}

/** A stop whose outcome no runtime will report any more; this runtime's own in-flight stop will. */
function isStopLeftUndecided(worker: WorkerDispatchRow | undefined, runtimeId: string): boolean {
  return (
    worker !== undefined &&
    (worker.state === 'stop_unknown' || isStopStrandedByAnotherRuntime(worker, runtimeId))
  )
}

/** As in worker-stop: a chat the user keeps open, or one this worker no longer owns, is not closed. */
function mayCloseChat(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.ownership_state === 'owned' &&
    !isUserKeptWorkerTerminalOwner(db, dispatchId)
  )
}

/** Settles a chat worker's undecided stop once its agent is proven gone. A stop cut off mid-way closes
 *  the chat first, as worker-stop would; if it stays open, worker-stop can still be retried. */
export async function settleLeftStop(
  { db, chats, runtimeId, reportDeps, resuming }: LeftStopDeps,
  dispatch: DispatchContextRow
): Promise<void> {
  const sessionId = dispatch.assignee_orca_session_id
  if (
    !runtimeId ||
    !sessionId ||
    sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation) !== sessionId ||
    !isStopLeftUndecided(db.workerDispatches.getWorkerDispatch(dispatch.id), runtimeId) ||
    db.federatedDispatches.getFederatedDispatch(dispatch.id)
  ) {
    return
  }
  const run = await chats?.exitedRun?.(sessionId)
  if (!run) {
    return
  }
  const readLeftStop = () => {
    const current = db.dispatches.getDispatchContextById(dispatch.id)
    const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
    return run.stillExited() &&
      current &&
      worker &&
      sameAssignee(current, dispatch) &&
      isStopLeftUndecided(worker, runtimeId) &&
      !resuming?.(dispatch.id)
      ? { current, worker }
      : undefined
  }
  let left = readLeftStop()
  if (left?.worker.state === 'stopping') {
    const stoppedAt = Date.parse(left.worker.updated_at)
    if (
      !(await run.close(
        stoppedAt,
        () => readLeftStop() !== undefined && mayCloseChat(db, dispatch.id)
      ))
    ) {
      return
    }
    left = readLeftStop()
  }
  if (left) {
    settleStoppedChatWorker(db, left.current, runtimeId, reportDeps)
  }
}
