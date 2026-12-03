import type {
  PipelineV2Invocation,
  PipelineV2Run,
  PipelineV2Submission
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import {
  decodePipelineJson,
  digestPipelineJson,
  pipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue } from '../../../../shared/pipelines/v3/data-schema'
import {
  bindWorkflowValues,
  type WorkflowAcceptedVisit
} from '../../../../shared/pipelines/v3/workflow-bindings'
import type { WorkflowPlan } from '../../../../shared/pipelines/v3/workflow-contract'
import type { PipelineV2Response } from '../v2/pipeline-v2-response'
import {
  WORKFLOW_MODEL_ACCEPTED_OUTCOME,
  WORKFLOW_AGENT_COMPLETED_OUTCOME,
  WORKFLOW_MODEL_OUTPUT_LIMIT,
  isWorkflowModelRun,
  pinsWorkflowModelResultSource,
  workflowModelInvocationRunId,
  workflowUsesAgentCompletion,
  type NativeWorkflowModelStage
} from './workflow-model-plan'
import { readWorkflowModelRun } from './workflow-model-runtime'
import type { WorkflowTemplatePort } from './workflow-template-port'

type ModelContext = Pick<
  Awaited<ReturnType<typeof readWorkflowModelRun>>,
  'plan' | 'stage' | 'runInput' | 'mixed' | 'command'
>

function projectNativeModelSubmission(
  outputDigest: string,
  ownerGate: boolean
): PipelineV2Submission {
  return {
    status: 'result',
    outcomeId: WORKFLOW_MODEL_ACCEPTED_OUTCOME,
    summary: ownerGate
      ? 'Validated workflow JSON is ready for owner review.'
      : 'The native Chat response passed the workflow output schema.',
    evidence: {
      stage: 'generic',
      statement: 'The exact native Chat response passed the published workflow output schema.',
      rationale: `Canonical workflow output digest ${outputDigest}`,
      files: []
    }
  }
}

function projectAgentCompletion(): PipelineV2Submission {
  return {
    status: 'result',
    outcomeId: WORKFLOW_AGENT_COMPLETED_OUTCOME,
    summary: 'Native agent turn completed.',
    evidence: {
      stage: 'generic',
      statement: 'The native Chat journal confirmed a successful root turn for the pinned request.',
      rationale: 'The final text is retained in the response observation.',
      files: []
    }
  }
}

function decodeModelOutput(text: string) {
  if (new TextEncoder().encode(text).byteLength > WORKFLOW_MODEL_OUTPUT_LIMIT) {
    throw new Error('pipeline_model_output_budget')
  }
  const output = decodePipelineJson(text)
  if (!pipelineJsonObject(output)) {
    throw new Error('pipeline_model_output_object_required')
  }
  return output
}

export function modelVisitOutput(
  plan: WorkflowPlan,
  stage: NativeWorkflowModelStage,
  invocation: PipelineV2Invocation,
  candidateId: string,
  text: string
) {
  const output = decodeModelOutput(text)
  assertDataValue(output, stage.outputSchema, plan.$defs)
  return {
    stageId: stage.id,
    visitId: invocation.visitId,
    invocationId: invocation.id,
    candidateId,
    outputDigest: digestPipelineJson(output),
    output
  }
}

export function observeWorkflowModelOutput(
  context: ModelContext,
  invocation: PipelineV2Invocation,
  text: string,
  observation: PipelineV2ResponseObservation,
  terminalPredecessors?: readonly WorkflowAcceptedVisit[]
): PipelineV2Response {
  try {
    const { plan, stage, runInput, mixed, command } = context
    if (workflowUsesAgentCompletion(stage, command)) {
      if (!mixed || terminalPredecessors) {
        bindWorkflowValues(plan, plan.outputs, plan.outputSchema, runInput, terminalPredecessors)
      }
      return { state: 'completed', result: projectAgentCompletion(), observation }
    }
    const projected = modelVisitOutput(plan, stage, invocation, invocation.id, text)
    if (!mixed || terminalPredecessors) {
      bindWorkflowValues(plan, plan.outputs, plan.outputSchema, runInput, [
        projected,
        ...(terminalPredecessors ?? [])
      ])
    }
    return {
      state: 'completed',
      result: projectNativeModelSubmission(projected.outputDigest, stage.acceptance.ownerGate),
      observation: { ...observation, workflowOutputDigest: projected.outputDigest }
    }
  } catch (error) {
    return {
      state: 'interrupted',
      observation: {
        ...observation,
        category: 'malformed_result',
        reason:
          error instanceof Error ? error.message.slice(0, 500) : 'pipeline_model_output_invalid'
      }
    }
  }
}

export function assertWorkflowModelEvidence(
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  result: PipelineV2Submission,
  observation: PipelineV2ResponseObservation | undefined,
  sourceRevision: string,
  expectedSource = run.sourceRevision
) {
  if (!isWorkflowModelRun(run.id)) {
    return
  }
  const stage = run.definition.stages.find(({ id }) => id === invocation.stageId)
  const pinsResultSource = pinsWorkflowModelResultSource(run.id)
  if (
    workflowModelInvocationRunId(invocation.id) !== run.id ||
    invocation.purpose !== 'stage' ||
    invocation.session?.kind !== 'structured' ||
    invocation.session.compatibilityKey !==
      run.effectiveExecutors[invocation.stageId]?.compatibilityKey ||
    (pinsResultSource
      ? sourceRevision !== observation?.workflowResultSourceRevision
      : sourceRevision !== invocation.sourceRevision) ||
    (pinsResultSource && !invocation.candidateId ? invocation.sourceRevision : sourceRevision) !==
      expectedSource ||
    observation?.category !== 'result' ||
    !observation.turnItemId
  ) {
    throw new Error('pipeline_workflow_model_evidence_mismatch')
  }
  const completion = stage?.outcomes[0]?.id === WORKFLOW_AGENT_COMPLETED_OUTCOME
  if (completion) {
    if (
      observation.workflowOutputDigest ||
      (observation.responseItemId &&
        (observation.rawResponse === undefined ||
          !observation.rawDigest ||
          (observation.rawTruncated === false
            ? pipelineV2Fingerprint(observation.rawResponse) !== observation.rawDigest
            : observation.rawTruncated !== true || observation.rawResponse.length !== 12000))) ||
      pipelineV2Fingerprint(result) !== pipelineV2Fingerprint(projectAgentCompletion())
    ) {
      throw new Error('pipeline_workflow_model_evidence_mismatch')
    }
    return
  }
  if (
    !observation.responseItemId ||
    !observation.workflowOutputDigest ||
    observation.rawTruncated !== false ||
    observation.rawResponse === undefined ||
    pipelineV2Fingerprint(observation.rawResponse) !== observation.rawDigest ||
    digestPipelineJson(decodeModelOutput(observation.rawResponse)) !==
      observation.workflowOutputDigest ||
    pipelineV2Fingerprint(result) !==
      pipelineV2Fingerprint(
        projectNativeModelSubmission(
          observation.workflowOutputDigest,
          stage?.ownerGate.enabled ?? true
        )
      )
  ) {
    throw new Error('pipeline_workflow_model_evidence_mismatch')
  }
}

export function acceptedWorkflowModelEvidence(
  run: PipelineV2Run,
  stageId: string,
  visit = run.visits[0],
  expectedSource = run.sourceRevision
) {
  const candidate = run.candidates.find(({ id }) => id === visit?.acceptedCandidateId)
  const invocation = run.invocations.find(({ id }) => id === candidate?.invocationId)
  const observation = invocation?.responseObservation
  if (
    visit?.stageId !== stageId ||
    visit.state !== 'completed' ||
    !candidate ||
    !invocation ||
    !observation ||
    invocation.state !== 'settled' ||
    invocation.stageId !== stageId ||
    workflowModelInvocationRunId(invocation.id) !== run.id ||
    candidate.id !== invocation.candidateId ||
    candidate.visitId !== visit.id ||
    candidate.visitId !== invocation.visitId ||
    candidate.dispatchId !== invocation.dispatchId ||
    candidate.sessionId !== invocation.session?.sessionId
  ) {
    throw new Error('pipeline_workflow_model_evidence_mismatch')
  }
  assertWorkflowModelEvidence(
    run,
    invocation,
    candidate.result,
    observation,
    candidate.sourceRevision,
    expectedSource
  )
  const { id, digest, ...body } = candidate
  if (id !== `candidate:${digest}` || digest !== pipelineV2Fingerprint(body)) {
    throw new Error('pipeline_workflow_model_evidence_mismatch')
  }
  return { visit, invocation, candidate, observation }
}

export function acceptedWorkflowModelVisit(
  run: PipelineV2Run,
  plan: WorkflowPlan,
  stage: NativeWorkflowModelStage
) {
  const { invocation, candidate, observation } = acceptedWorkflowModelEvidence(run, stage.id)
  const accepted = modelVisitOutput(plan, stage, invocation, candidate.id, observation.rawResponse!)
  return {
    accepted,
    modelResult: {
      dispatchId: candidate.dispatchId,
      invocationId: invocation.id,
      candidateId: candidate.id,
      candidateDigest: candidate.digest,
      sessionId: candidate.sessionId,
      sourceRevision: candidate.sourceRevision,
      requestMessageId: observation.requestMessageId,
      turnItemId: observation.turnItemId,
      responseItemId: observation.responseItemId,
      edgeId: stage.edges.find(({ on }) => on === 'accepted')!.id,
      outputDigest: accepted.outputDigest
    }
  }
}

export async function projectAcceptedWorkflowModel(
  templates: Pick<WorkflowTemplatePort, 'engineRun' | 'resolve'>,
  run: PipelineV2Run
) {
  const { binding, plan, stage, runInput } = await readWorkflowModelRun(templates, run)
  const pin = { key: binding.key, digest: binding.digest }
  if (run.state !== 'completed') {
    return pin
  }
  if (stage.resultMode === 'completion') {
    const { visit, invocation, observation, candidate } = acceptedWorkflowModelEvidence(
      run,
      stage.id
    )
    const { values } = bindWorkflowValues(plan, plan.outputs, plan.outputSchema, runInput)
    return {
      ...pin,
      outputs: values,
      agents: [
        {
          stageId: stage.id,
          visitId: visit.id,
          invocationId: invocation.id,
          candidateId: candidate.id,
          edgeId: stage.edges[0].id,
          sourceRevision: candidate.sourceRevision,
          observation
        }
      ]
    }
  }
  const { accepted, modelResult } = acceptedWorkflowModelVisit(run, plan, stage)
  const { values } = bindWorkflowValues(plan, plan.outputs, plan.outputSchema, runInput, [accepted])
  return { ...pin, outputs: values, modelResult }
}
