import type { PipelineStorePort } from '../pipeline-store-port'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import type {
  PipelineV2Candidate,
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import { pipelineV2RequiresReviewCommit } from '../../../../shared/pipelines/v2/pipeline-v2-review-policy'
import { classifyPipelineV2ResultObservation } from './pipeline-v2-response-observations'
import { isWorkflowModelRun, pinsWorkflowModelResultSource } from '../v3/workflow-model-plan'
import { assertWorkflowModelEvidence } from '../v3/workflow-model-response'

export function assertWorkflowModelResponseSource(
  invocation: PipelineV2Invocation,
  source: string
) {
  const observed = invocation.responseObservation
  if (
    (observed?.category === 'result' && !observed.workflowResultSourceRevision) ||
    (observed?.reason === 'pipeline_source_unavailable' && !observed.workflowResultSourceRevision)
  ) {
    throw new Error('pipeline_source_unavailable')
  }
  if (observed?.workflowResultSourceRevision && observed.workflowResultSourceRevision !== source) {
    throw new Error('pipeline_source_changed')
  }
}

export async function readPipelineV2ResponseSource(
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  candidateSource?: string
): Promise<string> {
  const stage = run.definition.stages.find((value) => value.id === invocation.stageId)!
  if (
    pipelineV2RequiresReviewCommit(run.definition, stage) &&
    (!invocation.reviewCommit ||
      (await ports.reviewCommit(run.workspace)) !== invocation.reviewCommit)
  ) {
    throw new Error('pipeline_source_changed')
  }
  const source = await ports.sourceRevision(run.workspace).catch(() => undefined)
  if (source === undefined) {
    throw new Error('pipeline_source_unavailable')
  }
  const pinsResultSource = pinsWorkflowModelResultSource(run.id)
  if (pinsResultSource) {
    assertWorkflowModelResponseSource(invocation, source)
  }
  if (
    (candidateSource !== undefined && candidateSource !== source) ||
    (!pinsResultSource &&
      (isWorkflowModelRun(run.id) ||
        stage.kind === 'checks' ||
        stage.independent ||
        stage.evidenceSchema === 'review') &&
      source !== invocation.sourceRevision)
  ) {
    throw new Error('pipeline_source_changed')
  }
  return source
}

export async function validatePipelineV2ResponseCandidate(
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  candidate: Pick<PipelineV2Candidate, 'sourceRevision' | 'result'>,
  observation: PipelineV2ResponseObservation
): Promise<void> {
  if (candidate.result.status !== 'result') {
    return
  }
  await readPipelineV2ResponseSource(ports, run, invocation, candidate.sourceRevision)
  assertWorkflowModelEvidence(
    run,
    invocation,
    candidate.result,
    observation,
    candidate.sourceRevision
  )
  const verified = classifyPipelineV2ResultObservation(
    run,
    invocation,
    candidate.result,
    observation
  )
  if (verified.category !== 'result') {
    throw new Error(verified.validationErrors?.[0]?.message ?? 'pipeline_stage_evidence_mismatch')
  }
}

export function commitPipelineV2ResponseState(
  store: PipelineStorePort,
  run: PipelineV2Run,
  command: PipelineV2Command
): PipelineV2Run | Promise<PipelineV2Run> {
  return store.commandV2(run.id, {
    requestId: `v2:${run.id}:${run.revision}:${command.kind}`,
    expectedRevision: run.revision,
    expectedInstanceId: run.workspace.instanceId,
    command
  })
}

export async function holdPipelineV2Response(
  store: PipelineStorePort,
  run: PipelineV2Run,
  invocationId: string,
  error: unknown,
  fallback = 'pipeline_response_settlement_unconfirmed'
): Promise<PipelineV2Run> {
  if (run.activeInvocationId !== invocationId) {
    return run
  }
  const reason =
    error instanceof Error && /^pipeline_[a-z_]+$/.test(error.message) ? error.message : fallback
  try {
    return await commitPipelineV2ResponseState(store, run, { kind: 'uncertain', reason })
  } catch (conflict) {
    const current = await store.getV2(run.id)
    if (
      current.revision !== run.revision ||
      current.workspace.instanceId !== run.workspace.instanceId
    ) {
      return current
    }
    throw conflict
  }
}

export async function adoptPipelineV2ResponseCandidate(
  store: PipelineStorePort,
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  candidate: PipelineV2Candidate,
  observation: PipelineV2ResponseObservation
): Promise<PipelineV2Run> {
  await validatePipelineV2ResponseCandidate(ports, run, invocation, candidate, observation)
  const settled = await ports.responseSettled?.(invocation, observation, candidate)
  if ((ports.responseSettled || pinsWorkflowModelResultSource(run.id)) && !settled) {
    throw new Error('pipeline_response_settlement_unconfirmed')
  }
  return commitPipelineV2ResponseState(store, run, { kind: 'settle', invocationId: invocation.id })
}
