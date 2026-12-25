import type { OrchestrationDb } from '../orchestration-db'

/** The agent's turn may outlive its process, so an exit does not prove this stop. */
export const TURN_UNPROVEN_STAGE = 'agent_turn_unproven'

export function isStopTurnUnproven(worker: { state: string; stage: string }): boolean {
  return (
    (worker.state === 'stopping' || worker.state === 'stop_unknown') &&
    worker.stage === TURN_UNPROVEN_STAGE
  )
}

/** worker-stop fenced this worker; one it ended as abandoned may still run its turn, unlike a worker-abandon. */
export function isFencedByStop(worker: { state: string; stage: string } | undefined): boolean {
  return (
    worker !== undefined &&
    (['stopping', 'stop_unknown', 'stopped'].includes(worker.state) ||
      (worker.state === 'abandoned' && worker.stage === TURN_UNPROVEN_STAGE))
  )
}

export function setWorkerStopTurnProven(
  db: OrchestrationDb,
  dispatchId: string,
  proven: boolean
): void {
  if (db.getWorkerDispatch(dispatchId)?.state !== 'stopping') {
    return
  }
  db.transitionLifecycle({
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
