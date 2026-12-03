import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RpcRequest } from '../core'
import type { WorkerLifecycleHostBinding } from './worker-lifecycle-grant'
import type { WorkerLifecycleInput } from './worker-lifecycle-input'

export function workerLifecycleMutationRequest(
  binding: WorkerLifecycleHostBinding,
  value: Exclude<WorkerLifecycleInput, { operation: 'receipt' }>
): RpcRequest {
  let request: RpcRequest
  const common = {
    id: value.id,
    authToken: '',
    orchestrationRequestId: value.requestId,
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    orchestrationCompatibilityEvidence: {
      terminalHandle: binding.terminalHandle,
      paneKey: binding.paneKey
    }
  }
  if (value.operation === 'worker_done' || value.operation === 'heartbeat') {
    request = {
      ...common,
      method: 'orchestration.send',
      params: {
        from: binding.terminalHandle,
        subject: value.operation === 'heartbeat' ? 'Worker heartbeat' : 'Worker report',
        body: value.operation === 'heartbeat' ? 'Worker remains active.' : value.body,
        type: value.operation,
        payload: JSON.stringify({
          taskId: binding.taskId,
          dispatchId: binding.dispatchId,
          ...(value.operation === 'worker_done' ? { outcome: value.outcome } : {})
        })
      }
    }
  } else if (value.operation === 'check') {
    request = {
      ...common,
      method: 'orchestration.check',
      params: {
        terminal: binding.terminalHandle,
        terminalPaneKey: binding.paneKey,
        wait: (value.waitMs ?? 0) > 0,
        timeoutMs: value.waitMs ?? 0
      }
    }
  } else {
    request = {
      ...common,
      method: 'orchestration.ask',
      params: {
        from: binding.terminalHandle,
        to: `run:${binding.runId}`,
        ...(value.operation === 'ask'
          ? { question: value.question, wait: false }
          : { resume: value.questionId, wait: true, timeoutMs: value.waitMs ?? 0 })
      }
    }
  }
  return request
}
