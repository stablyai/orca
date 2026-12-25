import {
  isOrchestrationMutation,
  isRetiredOrchestrationMethod,
  orchestrationMigrationData,
  type OrchestrationMigrationReason
} from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { isReplayOnlyRequest } from '../../../orchestration/db/mutation-receipts/replay-only-request'
import type { RpcEnvelopeMeta, RpcRequest, RpcResponse } from '../../core'
import { errorResponse } from '../../responses/rpc-response'

export function orchestrationMigrationFence(
  request: RpcRequest,
  meta: RpcEnvelopeMeta
): RpcResponse | undefined {
  let reason: OrchestrationMigrationReason | undefined
  // Admit only the calls whose existing receipt can be replayed.
  if (isReplayOnlyRequest(request)) {
    reason =
      isKeyedWorkerDone(request) || isKeyedAgentSend(request) || isForwardedWorkerStart(request)
        ? undefined
        : 'client_contract_unsupported'
  } else if (!isOrchestrationMutation(request.method, request.params)) {
    return undefined
  } else if (isRetiredOrchestrationMethod(request.method)) {
    reason = 'command_retired'
  } else if (request.orchestrationContractVersion === undefined) {
    reason = 'client_contract_missing'
  } else if (request.orchestrationContractVersion !== ORCHESTRATION_CONTRACT_VERSION) {
    reason = 'client_contract_unsupported'
  }
  if (!reason) {
    return undefined
  }
  return errorResponse(
    request.id,
    meta,
    'orchestration_migration_required',
    'This orchestration mutation uses an obsolete contract. No effects were applied.',
    orchestrationMigrationData(reason)
  )
}

function isForwardedWorkerStart(request: RpcRequest): boolean {
  const params = request.params
  return (
    request.method === 'orchestration.workerStart' &&
    !!request.orchestrationPeerRun &&
    typeof request.orchestrationRequestId === 'string' &&
    request.orchestrationRequestId.length > 0 &&
    typeof params === 'object' &&
    params !== null &&
    !('on' in params) &&
    'adoptTaskId' in params &&
    typeof params.adoptTaskId === 'string'
  )
}

/** An `agent send --retry-request`, which may only replay the receipt of its original request. */
function isKeyedAgentSend(request: RpcRequest): boolean {
  return (
    request.method === 'agent.send' &&
    typeof request.orchestrationRequestId === 'string' &&
    request.orchestrationRequestId.length > 0
  )
}

/** The replay-only worker_done send under its original request id. */
function isKeyedWorkerDone(request: RpcRequest): boolean {
  const params: unknown = request.params
  return (
    request.method === 'orchestration.send' &&
    typeof request.orchestrationRequestId === 'string' &&
    request.orchestrationRequestId.length > 0 &&
    typeof params === 'object' &&
    params !== null &&
    'type' in params &&
    params.type === 'worker_done'
  )
}
