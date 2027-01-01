import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'

/** Only the worker's own clean report leaves it `succeeded`; a stop, a failure or a Dispatch completed
 *  over it does not. A paired server's worker continues there, not here. */
export function reportedCleanly(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.dispatches.getDispatchContextById(dispatchId)?.status === 'completed' &&
    db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'succeeded' &&
    !db.federatedDispatches.getFederatedDispatch(dispatchId)
  )
}

/** Whether an answer to `askedBy`'s question may start its worker again after `latestId`: that worker's
 *  last work ended with a clean report, and no newer attempt replaced either Task's. */
export function answerContinuesWorker(
  db: OrchestrationDb,
  latestId: string,
  askedBy: string
): boolean {
  const asked = db.dispatches.getDispatchContextById(askedBy)
  if (!asked || isReplaced(db, asked)) {
    return false
  }
  let dispatch = db.dispatches.getDispatchContextById(latestId)
  while (dispatch && !isReplaced(db, dispatch)) {
    if (reportedCleanly(db, dispatch.id)) {
      return true
    }
    // A follow-up that failed before it placed an agent left the worker before it as it was.
    const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
    if (
      worker?.state !== 'failed' ||
      worker.agent_terminal_handle ||
      !dispatch.follow_up_of_dispatch_id
    ) {
      return false
    }
    dispatch = db.dispatches.getDispatchContextById(dispatch.follow_up_of_dispatch_id)
  }
  return false
}

export function assertAnswerContinuesWorker(
  db: OrchestrationDb,
  latestId: string,
  askedBy: string
): void {
  if (!answerContinuesWorker(db, latestId, askedBy)) {
    const taskId = db.dispatches.getDispatchContextById(askedBy)?.task_id
    throw new OrchestrationError(
      'consumer_fenced',
      `Dispatch ${askedBy} is not the current dispatch for task ${taskId}.`,
      { effectsApplied: false }
    )
  }
}

/** A newer attempt here is the Task's latest Dispatch; one on a paired server has no row here, but its
 *  placement takes the Task out of the state this Dispatch settled it in. */
function isReplaced(db: OrchestrationDb, dispatch: DispatchContextRow): boolean {
  const taskStatus = db.tasks.getTask(dispatch.task_id)?.status
  return (
    db.dispatches.getDispatchContext(dispatch.task_id)?.id !== dispatch.id ||
    taskStatus === 'dispatched' ||
    (dispatch.status === 'completed' && taskStatus !== 'completed')
  )
}
