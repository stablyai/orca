import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { isWorkerStopTurnUnproven } from '../../../../../orchestration/db/worker-dispatch/worker-stop-turn-proof'
import { isUserKeptWorkerTerminalOwner } from '../../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { describeUnconfirmedAgentStop } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RuntimeTerminalClose } from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { unknownReceipt } from './structured-worker-dispatch-stop'

/** The receipt of a stop that may not close its terminal: the user keeps it, or the worker no longer owns it. */
export function refuseCloseOfHeldTerminal(
  db: OrchestrationDb,
  dispatchId: string
): WorkerStopReceipt | null {
  const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
  const kept = isUserKeptWorkerTerminalOwner(db, dispatchId)
  if (resource?.ownership_state === 'owned' && !kept) {
    return null
  }
  const worker = db.getWorkerDispatch(dispatchId)
  // The pane's exit already recorded this stop's outcome.
  if (worker && worker.state !== 'stopping') {
    return unknownReceipt(dispatchId, worker, 'none')
  }
  const held = kept ? 'retained' : (resource?.ownership_state ?? 'unproven')
  return unknownReceipt(
    dispatchId,
    db.markWorkerStopUnknown(dispatchId, `The worker terminal is ${held}; no terminal was closed.`),
    'none'
  )
}

/** Settles the stop, or returns the receipt of a close that did not prove it. */
export function settleStopAfterClose(
  db: OrchestrationDb,
  dispatchId: string,
  closed: { close: RuntimeTerminalClose } | { error: string }
): WorkerStopReceipt | null {
  const worker = db.getWorkerDispatch(dispatchId)
  // A concurrent process exit already proves and settles stop; do not re-settle or report uncertainty.
  if (worker?.state === 'stopped') {
    return null
  }
  const processAction = 'error' in closed ? 'unknown' : 'closed_agent_terminal'
  // The pane's exit already recorded this stop's outcome.
  if (worker && worker.state !== 'stopping') {
    return unknownReceipt(dispatchId, worker, processAction)
  }
  if ('error' in closed) {
    return unknownReceipt(
      dispatchId,
      db.markWorkerStopUnknown(dispatchId, closed.error),
      processAction
    )
  }
  if (!closed.close.ptyKilled || (worker && isWorkerStopTurnUnproven(worker))) {
    // Tab retirement, or a killed PTY whose turn runs elsewhere, does not prove the agent stopped.
    return unknownReceipt(
      dispatchId,
      db.markWorkerStopUnknown(dispatchId, describeUnconfirmedAgentStop(closed.close)),
      processAction
    )
  }
  db.settleWorkerStop(dispatchId)
  return null
}
