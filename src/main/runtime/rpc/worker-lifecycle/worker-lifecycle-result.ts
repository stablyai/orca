import type { WorkerLifecycleOperation } from './worker-lifecycle-input'
import { workerLifecycleBidirectionalResult } from './worker-lifecycle-bidirectional-result'
import { hasWorkerDoneLifecycleVerdict } from '../../../../shared/orchestration/workers/worker-done-lifecycle-verdict'
import type { WorkerLifecycleNativeResult } from '../../../pty/worker-lifecycle/native-worker-lifecycle-broker'
import type { RpcResponse } from '../core'

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value.slice(0, 2048) : undefined

function settlement(value: unknown): WorkerLifecycleNativeResult {
  const lifecycle = record(record(value).lifecycle)
  if (!hasWorkerDoneLifecycleVerdict(value)) {
    return { ok: false, settlement: 'unknown', code: 'operation_unknown' }
  }
  if (lifecycle.action === 'rejected') {
    return {
      ok: false,
      settlement: 'rejected',
      code: text(lifecycle.code),
      reason: text(lifecycle.reason)
    }
  }
  return {
    ok: true,
    settlement: 'accepted',
    outcome:
      lifecycle.action === 'failed' || lifecycle.outcome === 'failed' ? 'failed' : 'succeeded',
    dispatchId: text(lifecycle.dispatchId),
    taskId: text(lifecycle.taskId)
  }
}

/** Return the durable verdict, without echoing report bodies or general runtime metadata. */
export function workerLifecycleResult(
  operation: WorkerLifecycleOperation | 'receipt',
  requestId: string,
  response: RpcResponse,
  originalOperation: WorkerLifecycleOperation = 'worker_done'
): WorkerLifecycleNativeResult {
  if (!response.ok) {
    return {
      ok: false,
      requestId,
      settlement: 'unknown',
      recovery: { operation: 'receipt', requestId },
      code: text(response.error.code),
      reason: text(response.error.message)
    }
  }
  if (operation === 'worker_done') {
    return { requestId, ...settlement(response.result) }
  }
  if (operation !== 'receipt') {
    return workerLifecycleBidirectionalResult(operation, requestId, response.result)
  }
  const result = record(response.result)
  if (result.requestId !== requestId) {
    return { ok: false, requestId, code: 'operation_unknown' }
  }
  if (result.state === 'completed') {
    return {
      requestId,
      state: 'completed',
      ...(originalOperation === 'worker_done'
        ? settlement(result.receipt)
        : workerLifecycleBidirectionalResult(originalOperation, requestId, result.receipt))
    }
  }
  if (result.state === 'pending' || result.state === 'absent') {
    return { ok: true, requestId, state: result.state, settlement: 'unknown' }
  }
  return { ok: false, requestId, code: 'operation_unknown', settlement: 'unknown' }
}
