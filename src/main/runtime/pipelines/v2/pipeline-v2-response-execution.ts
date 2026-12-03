import type { PipelineStorePort } from '../pipeline-store-port'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { commandPipelineV2, type PipelineV2Ports } from './pipeline-v2-execution'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import { pipelineV2RequiresReviewCommit } from '../../../../shared/pipelines/v2/pipeline-v2-review-policy'
import { classifyPipelineV2ResultObservation } from './pipeline-v2-response-observations'
import {
  adoptPipelineV2ResponseCandidate,
  assertWorkflowModelResponseSource,
  commitPipelineV2ResponseState,
  holdPipelineV2Response
} from './pipeline-v2-response-adoption'
import { isWorkflowModelRun, pinsWorkflowModelResultSource } from '../v3/workflow-model-plan'

export async function completePipelineV2Response(
  store: PipelineStorePort,
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  messageId: string
): Promise<void> {
  try {
    if (!ports.response || !ports.completeResponse) {
      throw new Error('pipeline_response_observer_unavailable')
    }
    const response = await ports.response(invocation, messageId)
    if (response.state === 'pending') {
      return
    }
    const pinsResultSource = pinsWorkflowModelResultSource(run.id)
    const sourceRevision = await ports.sourceRevision(run.workspace).catch(() => undefined)
    if (pinsResultSource && sourceRevision !== undefined) {
      assertWorkflowModelResponseSource(invocation, sourceRevision)
    }
    const stage = run.definition.stages.find((value) => value.id === invocation.stageId)!
    const sourceMismatch =
      (pipelineV2RequiresReviewCommit(run.definition, stage) &&
        (await ports.reviewCommit(run.workspace).catch(() => undefined)) !==
          invocation.reviewCommit) ||
      (sourceRevision !== undefined &&
        ((isWorkflowModelRun(run.id) && !pinsResultSource) ||
          stage.kind === 'checks' ||
          (stage.kind === 'agent' && stage.evidenceSchema === 'review')) &&
        sourceRevision !== invocation.sourceRevision)
    let observation = response.observation
    if (response.state === 'completed' && observation) {
      observation = classifyPipelineV2ResultObservation(
        run,
        invocation,
        response.result,
        observation
      )
    }
    const valid = response.state === 'completed' && observation?.category === 'result'
    if (pinsResultSource && valid && observation && sourceRevision !== undefined) {
      observation = { ...observation, workflowResultSourceRevision: sourceRevision }
    }
    if (sourceMismatch && observation) {
      observation = {
        ...observation,
        providerCategory:
          observation.category === 'source_mismatch'
            ? observation.providerCategory
            : observation.category,
        category: 'source_mismatch',
        reason: 'pipeline_source_changed'
      }
    } else if (sourceRevision === undefined && observation) {
      observation = {
        ...observation,
        category: observation.category === 'result' ? 'transport_unknown' : observation.category,
        reason: 'pipeline_source_unavailable'
      }
    }
    if (observation) {
      const interruptionConfirmed =
        sourceRevision !== undefined &&
        !sourceMismatch &&
        (response.state === 'interrupted' || (response.state === 'completed' && !valid))
      run = await commandPipelineV2(
        store,
        run.id,
        {
          kind: 'observe_response',
          invocationId: invocation.id,
          observation,
          ...(interruptionConfirmed ? { interruptionConfirmed: true } : {})
        },
        `observe-response:${invocation.id}:${pipelineV2Fingerprint(observation)}${interruptionConfirmed ? ':confirmed' : ''}`
      )
      invocation = run.invocations.find((value) => value.id === invocation.id)!
    }
    if (run.activeInvocationId !== invocation.id) {
      return
    }
    if (sourceRevision === undefined) {
      throw new Error('pipeline_source_unavailable')
    }
    if (response.state === 'unverifiable' || sourceMismatch) {
      throw new Error(
        sourceMismatch ? 'pipeline_source_changed' : 'pipeline_response_outcome_unknown'
      )
    }
    if (!observation || observation.requestMessageId !== messageId) {
      throw new Error('pipeline_response_outcome_unknown')
    }
    if (valid && response.state === 'completed' && invocation.state === 'running') {
      run = await commandPipelineV2(
        store,
        run.id,
        {
          kind: 'submit',
          invocationId: invocation.id,
          dispatchId: invocation.dispatchId!,
          inputRevision: invocation.inputRevision,
          sourceRevision,
          result: response.result
        },
        `response:${invocation.id}`
      )
      invocation = run.invocations.find((value) => value.id === invocation.id)!
    }
    if (run.activeInvocationId !== invocation.id) {
      return
    }
    const candidate = run.candidates.find((value) => value.id === invocation.candidateId)
    if (
      candidate &&
      (sourceRevision !== candidate.sourceRevision ||
        !valid ||
        response.state !== 'completed' ||
        pipelineV2Fingerprint(candidate.result) !== pipelineV2Fingerprint(response.result))
    ) {
      throw new Error('pipeline_response_candidate_changed')
    }
    await ports.completeResponse(invocation, invocation.responseObservation!, candidate)
    if (candidate) {
      await adoptPipelineV2ResponseCandidate(
        store,
        ports,
        run,
        invocation,
        candidate,
        invocation.responseObservation!
      )
      return
    }
    await commitPipelineV2ResponseState(store, run, {
      kind: 'interrupted',
      invocationId: invocation.id,
      reason: `pipeline_response_${observation.category}`
    })
  } catch (error) {
    await holdPipelineV2Response(store, run, invocation.id, error, 'pipeline_response_invalid')
  }
}
