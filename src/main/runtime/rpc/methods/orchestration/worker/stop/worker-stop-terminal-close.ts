import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { isUserKeptWorkerTerminalOwner } from '../../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { describeUnconfirmedAgentStop } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RuntimeTerminalClose } from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RemoteStopReceipt } from './worker-stop-remote-receipt'
import { unknownReceipt } from './structured-worker-dispatch-stop'

/** The receipt of a stop that may not close its terminal: the user keeps it, or the worker no longer owns it. */
export function refuseCloseOfHeldTerminal(
  db: OrchestrationDb,
  dispatchId: string
): WorkerStopReceipt | null {
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const kept = isUserKeptWorkerTerminalOwner(db, dispatchId)
  if (resource?.ownership_state === 'owned' && !kept) {
    return null
  }
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (worker && worker.state !== 'stopping') {
    return settledByExitReceipt(dispatchId, worker, 'none')
  }
  const held = kept ? 'retained' : (resource?.ownership_state ?? 'unproven')
  return unknownReceipt(
    dispatchId,
    db.workerStops.markWorkerStopUnknown(
      dispatchId,
      `The worker terminal is ${held}; no terminal was closed.`
    ),
    'none'
  )
}

/** The process is gone; an agent whose turn may run on elsewhere is still reported as unconfirmed. */
function settledByExitReceipt(
  dispatchId: string,
  worker: { state: string; last_error: string | null },
  processAction: string
): WorkerStopReceipt {
  const state = worker.state === 'abandoned' ? 'stop_unknown' : worker.state
  return unknownReceipt(dispatchId, { ...worker, state }, processAction)
}

/** Settles the stop, or returns the receipt of a close that did not prove it. */
export function settleStopAfterClose(
  db: OrchestrationDb,
  dispatchId: string,
  closed: { close: RuntimeTerminalClose } | { error: string }
): WorkerStopReceipt | null {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  // A concurrent process exit already proves and settles stop; do not re-settle or report uncertainty.
  if (worker?.state === 'stopped') {
    return null
  }
  const processAction = 'error' in closed ? 'unknown' : 'closed_agent_terminal'
  if (worker && worker.state !== 'stopping') {
    return settledByExitReceipt(dispatchId, worker, processAction)
  }
  if ('error' in closed) {
    return unknownReceipt(
      dispatchId,
      db.workerStops.markWorkerStopUnknown(dispatchId, closed.error),
      processAction
    )
  }
  if (!closed.close.ptyKilled) {
    // Tab retirement alone does not prove the agent stopped.
    return unknownReceipt(
      dispatchId,
      db.workerStops.markWorkerStopUnknown(dispatchId, describeUnconfirmedAgentStop(closed.close)),
      processAction
    )
  }
  const settled = db.workerStops.settleWorkerStop(dispatchId, {
    error: describeUnconfirmedAgentStop(closed.close),
    processExited: true
  })
  return settled.state === 'stopped'
    ? null
    : settledByExitReceipt(dispatchId, settled, processAction)
}

/** A host that killed the process without confirming the stop could not prove the agent's turn ended. */
export function federatedUnprovenStopReceipt(
  db: OrchestrationDb,
  dispatchId: string,
  remote: RemoteStopReceipt
): WorkerStopReceipt {
  const reason = remote.lastError ?? `The worker server returned ${remote.state}.`
  const { close } = remote
  const processKilled =
    typeof close === 'object' && close !== null && 'ptyKilled' in close && close.ptyKilled === true
  if (remote.state === 'stop_unknown' && processKilled) {
    const worker = db.workerStops.reconcileFederatedWorkerStop(dispatchId, { reason })
    return settledByExitReceipt(dispatchId, worker, remote.processAction)
  }
  return unknownReceipt(
    dispatchId,
    db.workerStops.markWorkerStopUnknown(dispatchId, reason),
    remote.processAction
  )
}
