import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'

/** The agent's turn may outlive its process, so an exit does not prove this stop. */
const TURN_UNPROVEN_STAGE = 'agent_turn_unproven'

export function isWorkerStopTurnUnproven(worker: { state: string; stage: string }): boolean {
  return (
    (worker.state === 'stopping' || worker.state === 'stop_unknown') &&
    worker.stage === TURN_UNPROVEN_STAGE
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
  transitionLifecycleWithDb(db.db, {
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
