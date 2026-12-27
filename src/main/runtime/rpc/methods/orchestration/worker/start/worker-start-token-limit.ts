import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { stopStartedWorkerAtLimit } from '../../../../../orchestration/workers/token-limit/worker-token-limit-stop'
import { stopWorkerAndHelpers } from '../worker-stop'
import { afterWorkerStartWait } from './readiness/worker-start-waits'

/** Usage that arrived while the start was settling could not stop the worker; this does. */
export function enforceTokenLimitAfterStart(runtime: OrcaRuntimeService, receipt: unknown): void {
  const dispatchId =
    receipt && typeof receipt === 'object' && 'dispatchId' in receipt
      ? receipt.dispatchId
      : undefined
  if (typeof dispatchId !== 'string') {
    return
  }
  const enforce = () => {
    void stopStartedWorkerAtLimit(dispatchId, {
      db: runtime.getOrchestrationDb(),
      stopWorker: (id) => stopWorkerAndHelpers(runtime, id, undefined),
      notify: runtime.parts.workers.workerTurnStopReportDeps.notify
    }).catch((error: unknown) => {
      console.warn('[orchestration] token limit check after a start failed', dispatchId, error)
    })
  }
  afterWorkerStartWait(dispatchId, 'token-limit', enforce)
  enforce()
}
