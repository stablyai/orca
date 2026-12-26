import type { OrchestrationDb } from '../orchestration-db'

/** The agent's turn may outlive its process, so an exit does not prove this stop. */
export const TURN_UNPROVEN_STAGE = 'agent_turn_unproven'

/** `processExited` is false when the agent quit but its pane stays open. `assignment_settled` ends
 *  only the assignment: the agent, in a terminal Orca did not create, may run on. */
export type StoppedAgentEnd = {
  error?: string
  processExited: boolean
  stage?: 'assignment_settled'
}

type WorkerProgress = { state: string; stage: string }

export function isStopTurnUnproven(worker: WorkerProgress): boolean {
  return (
    (worker.state === 'stopping' || worker.state === 'stop_unknown') &&
    worker.stage === TURN_UNPROVEN_STAGE
  )
}

/** worker-stop ended this worker, but its turn may still run; a worker-abandon leaves another stage. */
function isEndedWithTurnUnproven(worker: WorkerProgress): boolean {
  return worker.state === 'abandoned' && worker.stage === TURN_UNPROVEN_STAGE
}

export function isEndedByStop(worker: WorkerProgress): boolean {
  return worker.state === 'stopped' || isEndedWithTurnUnproven(worker)
}

/** worker-stop fenced this worker, whether or not the stop has settled. */
export function isFencedByStop(worker: WorkerProgress | undefined): boolean {
  return (
    worker !== undefined &&
    (worker.state === 'stopping' || worker.state === 'stop_unknown' || isEndedByStop(worker))
  )
}

export function setWorkerStopTurnProven(
  db: OrchestrationDb,
  dispatchId: string,
  proven: boolean
): void {
  if (db.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'stopping') {
    return
  }
  db.lifecycle.transitionLifecycle({
    entity: 'worker',
    id: dispatchId,
    from: 'stopping',
    to: 'stopping',
    projection: {
      stage: proven ? 'stop_requested' : TURN_UNPROVEN_STAGE,
      updated_at: new Date().toISOString()
    }
  })
}
