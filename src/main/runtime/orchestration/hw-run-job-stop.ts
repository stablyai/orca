import type { OrcaRuntimeService } from '../orca-runtime'
import { stopSingleWorker } from '../rpc/methods/orchestration/worker/stop/single-worker-stop'
import { getRemoteDispatch } from './db/remote-owned/remote-dispatch-records'
import { getRemotePlacement } from './db/remote-owned/remote-placement-hold'
import type { HwRunReceipt } from './hw-run-admission'
import { requireHwRunWorker } from './hw-run-job-reader'

const localHost = JSON.stringify({ kind: 'local', hostId: 'local' })

export async function cancelHwRunJob(
  runtime: OrcaRuntimeService,
  receipt: HwRunReceipt
): Promise<Record<string, string>> {
  const db = runtime.getExistingOrchestrationDb()
  if (!db) {
    throw new Error('HW-run orchestration database unavailable.')
  }
  const { dispatch, worker } = requireHwRunWorker(db, receipt)
  const id = receipt.dispatchId
  // Finished workers need no stop, so a dispatch that failed before it had a host scope still answers.
  if (worker.state === 'stopped') {
    return { state: 'cancelled' }
  }
  if (worker.state === 'succeeded' || worker.state === 'failed' || worker.state === 'abandoned') {
    return { state: 'already_finished' }
  }
  if (worker.state === 'stopping' || worker.state === 'stop_unknown') {
    return { state: 'stop_unknown' }
  }
  if (
    db.getRun(receipt.runId)?.home_database !== 'this_database' ||
    dispatch.host_scope !== localHost ||
    db.getFederatedDispatch(id) ||
    db.getRemoteDispatchAttachment(id) ||
    getRemoteDispatch(db, id) ||
    getRemotePlacement(db, receipt.taskId)
  ) {
    throw new Error('HW-run can only stop a local worker.')
  }
  // The stop re-proves terminal ownership itself; a starting job has no bound terminal yet.
  const stopped = await stopSingleWorker(runtime, id, undefined)
  return {
    state: stopped.dispatchId === id && stopped.state === 'stopped' ? 'cancelled' : 'stop_unknown'
  }
}
