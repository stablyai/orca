import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { completeWorkerTerminalRelease } from '../release/worker-release-completion'

/** Releases an already-settled failed/stopped worker's owned terminal when worker-stop is invoked. */
export async function stopAlreadySettledWorkerTerminal(
  runtime: OrcaRuntimeService,
  db: ReturnType<OrcaRuntimeService['getOrchestrationDb']>,
  dispatchId: string,
  state: string
): Promise<WorkerStopReceipt> {
  const settled: WorkerStopReceipt = {
    dispatchId,
    state,
    alreadySettled: true,
    processAction: 'none'
  }
  if (state !== 'failed' && state !== 'stopped') {
    return settled
  }
  const requested = db.requestSettledWorkerTerminalRelease(dispatchId)
  if (requested.disposition !== 'requested') {
    return settled
  }
  const receipt = await completeWorkerTerminalRelease({
    runtime,
    db,
    dispatchId,
    resource: requested.resource,
    mode: 'interactive'
  })
  return {
    dispatchId,
    state,
    alreadySettled: true,
    processAction: receipt.processAction,
    ...(receipt.lastError ? { lastError: receipt.lastError } : {}),
    ...(receipt.recovery && receipt.state !== 'released' && receipt.state !== 'already_released'
      ? { warning: receipt.recovery }
      : {})
  }
}
