import type { WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { isStopTurnUnproven } from './worker-stop-turn-proof'
import { settleStopUnknownWorkerTerminalAutoRelease } from '../worker-terminal/worker-terminal-auto-release'

/** `processGone`: the stop proved the worker never started or its process absent, so its terminal closes. */
export function markWorkerStopUnknown(
  this: OrchestrationDb,
  dispatchId: string,
  reason: string,
  processGone = false
): WorkerDispatchRow {
  const worker = this.getWorkerDispatch(dispatchId)
  if (!worker || worker.state !== 'stopping') {
    throw new OrchestrationError('dispatch_inactive', `Dispatch ${dispatchId} is not stopping.`)
  }
  this.db.exec('SAVEPOINT mark_worker_stop_unknown')
  try {
    transitionLifecycleWithDb(this.db, {
      entity: 'worker',
      id: dispatchId,
      from: 'stopping',
      to: 'stop_unknown',
      projection: {
        stage: isStopTurnUnproven(worker) ? worker.stage : 'stop_outcome_unknown',
        last_error: reason,
        updated_at: new Date().toISOString()
      }
    })
    settleStopUnknownWorkerTerminalAutoRelease(this, dispatchId, processGone)
    this.db.exec('RELEASE mark_worker_stop_unknown')
    return this.getWorkerDispatch(dispatchId) as WorkerDispatchRow
  } catch (error) {
    this.db.exec('ROLLBACK TO mark_worker_stop_unknown')
    this.db.exec('RELEASE mark_worker_stop_unknown')
    throw error
  }
}
