import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { WorkflowOperationBinding } from './workflow-operation-admission'

export function workflowEffectId(invocationId: string) {
  return `operation:${digestPipelineJson(invocationId)}`
}

export function workflowOperationIdentity(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  invocation: PipelineV2Invocation
) {
  const { hostId, instanceId: workspaceInstanceId, projectId } = run.workspace
  const effectId = workflowEffectId(invocation.id)
  return {
    hostId,
    workspaceInstanceId,
    projectId,
    effectId,
    runId: run.id,
    visitId: invocation.visitId,
    invocationId: invocation.id,
    attemptId: `${effectId}:attempt:1`,
    requestId: `${effectId}:request`,
    idempotencyKey: effectId,
    definitionDigest: binding.digest,
    sourceDigest: digestPipelineJson(invocation.sourceRevision),
    buildDigest: digestPipelineJson({
      sourceRevision: invocation.sourceRevision,
      baseCommit: binding.admission.baseCommit
    }),
    runRevision: invocation.inputRevision + 1
  }
}
