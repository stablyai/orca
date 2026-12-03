import {
  ParallelBranchResult,
  type ParallelWorkspaceBinding
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { OperationInvocation } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  operationStageDecision,
  type OperationStageInput,
  type PipelineOperationStage
} from './pipeline-operation-stage'
import type { OperationReceipt } from './pipeline-operation-contract'
import type { ParallelEncode } from './pipeline-parallel-inputs'
import { operationSha256 } from './pipeline-operation-registry'
import type { ParallelAttempt } from './pipeline-parallel-state'

type OperationRunPins = Pick<
  OperationInvocation,
  'runRevision' | 'definitionDigest' | 'sourceDigest' | 'buildDigest'
>

export function parallelOperationInput(
  encode: ParallelEncode,
  attempt: ParallelAttempt,
  workspace: ParallelWorkspaceBinding,
  run: OperationRunPins,
  operation: OperationStageInput['operation'],
  targetPin: OperationStageInput['targetPin'],
  inputs: OperationStageInput['inputs']
): OperationStageInput {
  const { scope, key, invocationId, attemptId, pinDigest } = attempt.selector
  return {
    invocation: {
      ...run,
      hostId: workspace.hostId,
      workspaceInstanceId: workspace.instanceId,
      projectId: scope.projectId,
      runId: scope.runId,
      visitId: scope.visitId,
      invocationId,
      attemptId,
      requestId: attemptId,
      effectId: `effect:${attemptId}`,
      idempotencyKey: operationSha256(encode([scope.runId, scope.visitId, key, pinDigest]))
    },
    operation,
    targetPin,
    inputs
  }
}

export async function executeParallelOperation(
  stage: PipelineOperationStage,
  encode: ParallelEncode,
  input: OperationStageInput,
  signal?: AbortSignal
): Promise<ParallelBranchResult> {
  return parallelOperationResult(encode, await stage.execute(input, signal))
}

export function parallelOperationResult(
  encode: ParallelEncode,
  receipt: OperationReceipt
): ParallelBranchResult {
  const decision = operationStageDecision(receipt)
  const evidence = [
    { receiptId: receipt.effect.receiptId, digest: operationSha256(encode(receipt.effect)) }
  ]
  const usage = receipt.execution ? { stdoutBytes: receipt.execution.stdoutBytes } : null
  if (decision.state === 'accepted') {
    evidence.push({
      receiptId: decision.acceptance.receiptId,
      digest: operationSha256(encode(decision.acceptance))
    })
    return ParallelBranchResult.parse({
      state: 'complete',
      output: decision.acceptance.output,
      evidence,
      usage
    })
  }
  if (decision.state === 'failed') {
    return { state: 'failed', evidence, usage }
  }
  if (receipt.effect.state === 'not_applied') {
    const reason =
      receipt.reason === 'resource_conflict' || receipt.reason === 'target_changed'
        ? receipt.reason
        : 'execution_blocked'
    return { state: 'blocked', reason, evidence, usage }
  }
  return { state: 'unknown', evidence, usage }
}
