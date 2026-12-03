import type {
  PipelineDecisionSubject,
  PipelineHoldReason
} from '../../../../shared/pipelines/v3/pipeline-decision-record'
import type { OperationReceipt } from './pipeline-operation-contract'
import { operationStageDecision } from './pipeline-operation-stage'
import type { PipelineTransitionFact } from './pipeline-transition-decision'

function hold(reason: PipelineHoldReason): PipelineTransitionFact {
  return { state: 'hold', reason, output: null }
}

export function operationPipelineTransitionFact(
  subject: PipelineDecisionSubject,
  receipt: OperationReceipt,
  digest: (value: unknown) => string
): PipelineTransitionFact {
  const { invocation } = receipt.identity
  if (
    invocation.hostId !== subject.hostId ||
    invocation.workspaceInstanceId !== subject.workspaceInstanceId ||
    invocation.runId !== subject.runId ||
    invocation.visitId !== subject.visitId ||
    invocation.invocationId !== subject.invocationId ||
    invocation.definitionDigest !== subject.definitionDigest ||
    invocation.runRevision > subject.runRevision
  ) {
    return hold('unconfirmed')
  }
  const { sourceDigest, buildDigest } = invocation
  const settled = operationStageDecision(receipt)
  if (settled.state === 'accepted') {
    const { receiptId, candidateId, execution, effect, outputDigest, output } = settled.acceptance
    return {
      state: 'accepted',
      output,
      pin: {
        candidateId,
        outputDigest,
        evidence: {
          kind: 'operation',
          acceptance: { receiptId, digest: digest(settled.acceptance) },
          execution,
          effect,
          sourceDigest,
          buildDigest
        }
      }
    }
  }
  if (receipt.disposition === 'invalid_result') {
    return hold('invalid_output')
  }
  if (settled.state === 'failed') {
    return {
      state: 'failed',
      output: null,
      proof: {
        kind: 'operation',
        effect: { receiptId: receipt.effect.receiptId, digest: digest(receipt.effect) },
        sourceDigest,
        buildDigest
      }
    }
  }
  const { disposition } = settled
  if (disposition === 'blocked' || disposition === 'interrupted' || disposition === 'owner_wait') {
    return hold(disposition)
  }
  return hold('unknown')
}
