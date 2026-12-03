import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import type { PipelineV2Receipt } from '../../../../shared/pipelines/v2/pipeline-v2-results'
import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { OperationScope } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type {
  OperationReceipt,
  WorkflowOperationReconcileRequest
} from './pipeline-operation-contract'

export function workflowOperationReconcileRequestId(scope: WorkflowOperationReconcileRequest) {
  return `operation-reconcile:${digestPipelineJson([scope.effectId, scope.requestId])}`
}

export function scopedOperationReceipt(
  scope: OperationScope,
  receipt: OperationReceipt | undefined
) {
  const invocation = receipt?.identity.invocation
  return invocation &&
    invocation.effectId === scope.effectId &&
    invocation.runId === scope.runId &&
    invocation.invocationId === scope.invocationId &&
    invocation.hostId === scope.hostId &&
    invocation.projectId === scope.projectId &&
    invocation.workspaceInstanceId === scope.workspaceInstanceId
    ? receipt
    : undefined
}

export function workflowOperationReconcileSettlement(
  scope: WorkflowOperationReconcileRequest,
  effectRevision: number
) {
  const { runId, workspaceInstanceId, invocationId, expectedRunRevision } = scope
  return {
    runId,
    workspaceInstanceId,
    invocationId,
    expectedRunRevision,
    effectRevision,
    requestId: workflowOperationReconcileRequestId(scope)
  }
}

export function legacyOperationReconcileReply(
  scope: WorkflowOperationReconcileRequest,
  prior: PipelineV2Receipt,
  effectReceipt: OperationReceipt | undefined
) {
  if (
    prior.kind !== 'operation' ||
    prior.workspaceInstanceId !== scope.workspaceInstanceId ||
    prior.inputRevision !== scope.expectedRunRevision
  ) {
    throw new Error('pipeline_request_conflict')
  }
  const receipt = scopedOperationReceipt(scope, effectReceipt)
  if (
    !receipt ||
    prior.payloadDigest !==
      pipelineV2Fingerprint(workflowOperationReconcileSettlement(scope, receipt.revision))
  ) {
    throw new Error('pipeline_operation_reconcile_outcome_unavailable')
  }
  return receipt
}
