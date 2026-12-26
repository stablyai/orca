import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { sessionIdFromStructuredWorkerIncarnation } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { bounceStoppedWorkerUnreadMail } from '../../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { releaseStructuredWorkerSession } from '../../structured-workers/orchestration-structured-worker-session'

/** Orca never closes a terminal it did not create; ending the assignment frees it for the next start. */
export function stopExternalTerminalWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): WorkerStopReceipt {
  const worker = db.workerStops.settleWorkerStop(dispatchId, {
    processExited: false,
    stage: 'assignment_settled'
  })
  // The chat stays open, so mail cards and parked mail for this Dispatch must not run, as on abandon.
  runtime.withdrawStaleChatMail([`dispatch:${dispatchId}`])
  releaseStructuredWorkerSession(
    sessionIdFromStructuredWorkerIncarnation(
      db.dispatches.getDispatchContextById(dispatchId)?.process_incarnation
    ),
    runtime
  )
  bounceStoppedWorkerUnreadMail(runtime, db, dispatchId)
  runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  return {
    dispatchId,
    state: worker.state,
    alreadySettled: false,
    processAction: 'none',
    warning:
      'The assignment was stopped, but Orca did not create its terminal or chat and left it open; the agent in it may still be running.'
  }
}
