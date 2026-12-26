import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { sessionIdFromStructuredWorkerIncarnation } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { bounceStoppedWorkerUnreadMail } from '../../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { errorMessage } from '../../../../../../../shared/errors/error-message'
import { releaseStructuredWorkerSession } from '../../structured-workers/orchestration-structured-worker-session'

/** Stops a start still waiting on its agent, or a worker in a terminal Orca did not create. A waiting start
 *  typed nothing and bound no worker identity yet, so the terminal it created is closed by its custody
 *  alone; a reused one is left as is, and an agent already working in it only loses its assignment. */
export async function stopWithoutInspection(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  handle: string,
  awaitingAgent: boolean
): Promise<WorkerStopReceipt> {
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const owned = resource?.ownership_state === 'owned' && resource.terminal_handle === handle
  const closed = owned
    ? await runtime.closeTerminal(handle).catch((error: unknown) => ({
        error: errorMessage(error)
      }))
    : null
  // A concurrent exit already settled it.
  if (db.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'stopped') {
    if (closed && ('error' in closed || !closed.ptyKilled)) {
      const reason =
        'error' in closed
          ? closed.error
          : 'Its terminal closed, but the agent was not proven stopped.'
      const worker = db.workerStops.markWorkerStopUnknown(dispatchId, reason)
      return {
        dispatchId,
        state: worker.state,
        alreadySettled: false,
        processAction: 'unknown',
        lastError: reason
      }
    }
    db.workerStops.settleWorkerStop(
      dispatchId,
      awaitingAgent ? undefined : { processExited: false, stage: 'assignment_settled' }
    )
  }
  if (!awaitingAgent) {
    // The chat stays open, so mail cards and parked mail for this Dispatch must not run, as on abandon.
    runtime.withdrawStaleChatMail([`dispatch:${dispatchId}`])
    releaseStructuredWorkerSession(
      sessionIdFromStructuredWorkerIncarnation(
        db.dispatches.getDispatchContextById(dispatchId)?.process_incarnation
      ),
      runtime
    )
  }
  bounceStoppedWorkerUnreadMail(runtime, db, dispatchId)
  runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  return {
    dispatchId,
    state: db.workerDispatches.getWorkerDispatch(dispatchId)?.state ?? 'stopped',
    alreadySettled: false,
    processAction: closed ? 'closed_agent_terminal' : 'none',
    ...(awaitingAgent
      ? {}
      : {
          warning:
            'The assignment was stopped, but Orca did not create its terminal or chat and left it open; the agent in it may still be running.'
        })
  }
}
