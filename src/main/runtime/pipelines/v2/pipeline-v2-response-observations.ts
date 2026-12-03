import type {
  PipelineV2Candidate,
  PipelineV2Invocation,
  PipelineV2Run,
  PipelineV2Submission
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import { requirePipelineV2StageEvidence } from './pipeline-v2-completion'

export type PipelineV2ResponseReportPort<T> = (
  invocation: PipelineV2Invocation,
  observation: PipelineV2ResponseObservation,
  candidate?: PipelineV2Candidate
) => Promise<T>

function pipelineV2ResponseIdentity(observation: PipelineV2ResponseObservation) {
  const { rawResponse: _raw, rawTruncated: _truncated, usage: _usage, ...identity } = observation
  return identity
}

export function pipelineV2ResponseDigest(
  invocation: PipelineV2Invocation,
  observation: PipelineV2ResponseObservation,
  candidate?: PipelineV2Candidate
): string {
  return pipelineV2Fingerprint({
    invocationId: invocation.id,
    sessionId: invocation.session?.sessionId,
    observation: pipelineV2ResponseIdentity(observation),
    candidateDigest: candidate?.digest,
    outcome: candidate?.result.status === 'result' ? 'succeeded' : 'failed'
  })
}

export function classifyPipelineV2ResultObservation(
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  result: PipelineV2Submission,
  observation: PipelineV2ResponseObservation
): PipelineV2ResponseObservation {
  const stage = run.definition.stages.find((value) => value.id === invocation.stageId)!
  try {
    requirePipelineV2StageEvidence(run, result)
    if (
      result.status === 'result' &&
      !stage.outcomes.some((outcome) => outcome.id === result.outcomeId)
    ) {
      throw new Error('pipeline_invalid_outcome')
    }
    return observation
  } catch (error) {
    return {
      ...observation,
      category: 'malformed_result',
      validationErrors: [
        {
          path: 'result',
          code: 'stage_contract',
          message: error instanceof Error ? error.message : 'pipeline_stage_evidence_mismatch'
        }
      ]
    }
  }
}

export function retainPipelineV2ResponseObservation(
  run: PipelineV2Run,
  invocationId: string,
  observation: PipelineV2ResponseObservation,
  interruptionConfirmed?: true
): void {
  const invocation = run.invocations.find((value) => value.id === invocationId)
  if (!invocation || invocation.id !== run.activeInvocationId) {
    throw new Error('pipeline_invocation_conflict')
  }
  const previous = invocation.responseObservation
  if (invocation.candidateId && !previous) {
    throw new Error('pipeline_response_candidate_changed')
  }
  if (
    previous &&
    (invocation.candidateId ||
      previous.workflowResultSourceRevision ||
      invocation.responseInterruptionConfirmed ||
      (previous.category === 'result' && observation.category === 'result') ||
      (interruptionConfirmed &&
        previous.category !== 'source_mismatch' &&
        previous.reason !== 'pipeline_source_unavailable'))
  ) {
    if (
      pipelineV2ResponseDigest(invocation, previous) !==
      pipelineV2ResponseDigest(invocation, observation)
    ) {
      throw new Error('pipeline_response_candidate_changed')
    }
    if (interruptionConfirmed) {
      invocation.responseInterruptionConfirmed = true
    }
    return
  }
  if (previous && JSON.stringify(previous) !== JSON.stringify(observation)) {
    if (
      previous.requestMessageId !== observation.requestMessageId ||
      previous.clientMessageId !== observation.clientMessageId ||
      previous.turnItemId !== observation.turnItemId ||
      previous.responseItemId !== observation.responseItemId ||
      previous.rawDigest !== observation.rawDigest
    ) {
      throw new Error('pipeline_response_candidate_changed')
    }
    const history = invocation.responseHistory ?? []
    if (history.length >= 8) {
      throw new Error('pipeline_response_observation_limit')
    }
    invocation.responseHistory = [...history, previous]
  }
  invocation.responseObservation = observation
  if (interruptionConfirmed) {
    invocation.responseInterruptionConfirmed = true
  }
}
