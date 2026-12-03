import type { PipelineStorePort } from '../pipeline-store-port'
import type {
  PipelineV2Run,
  PipelineV2Invocation,
  PipelineV2Candidate
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import {
  classifyPipelineV2ResultObservation,
  pipelineV2ResponseDigest
} from './pipeline-v2-response-observations'
import { readPipelineV2ResponsePin } from './pipeline-v2-response'
import { pinsWorkflowModelResultSource } from '../v3/workflow-model-plan'
import {
  adoptPipelineV2ResponseCandidate,
  commitPipelineV2ResponseState,
  holdPipelineV2Response,
  readPipelineV2ResponseSource,
  validatePipelineV2ResponseCandidate
} from './pipeline-v2-response-adoption'

type Recovery =
  | {
      state: 'result'
      response: NonNullable<Extract<PipelineV2Command, { kind: 'reconcile' }>['response']>
    }
  | { state: 'interrupted'; observation: PipelineV2ResponseObservation }

function checkpoint(
  invocation: PipelineV2Invocation,
  candidate: PipelineV2Candidate | undefined,
  messageId: string
): Recovery | undefined {
  const observation = invocation.responseObservation
  if (!observation) {
    return undefined
  }
  if (observation.requestMessageId !== messageId) {
    throw new Error('pipeline_response_dispatch_conflict')
  }
  if (candidate && observation.category === 'result') {
    return {
      state: 'result',
      response: { observation, result: candidate.result, sourceRevision: candidate.sourceRevision }
    }
  }
  if (!candidate && !invocation.candidateId && observation.category !== 'result') {
    return { state: 'interrupted', observation }
  }
  return undefined
}

function observed(recovery: Recovery): PipelineV2ResponseObservation {
  return recovery.state === 'result' ? recovery.response.observation : recovery.observation
}

function assertSameResponse(
  invocation: PipelineV2Invocation,
  candidate: PipelineV2Candidate | undefined,
  stored: Recovery,
  recovered: Recovery
): void {
  if (
    pipelineV2ResponseDigest(invocation, observed(stored), candidate) !==
      pipelineV2ResponseDigest(invocation, observed(recovered), candidate) ||
    (stored.state === 'result' &&
      (recovered.state !== 'result' ||
        stored.response.sourceRevision !== recovered.response.sourceRevision ||
        pipelineV2Fingerprint(stored.response.result) !==
          pipelineV2Fingerprint(recovered.response.result)))
  ) {
    throw new Error('pipeline_response_candidate_changed')
  }
}

export async function readPipelineV2ResponseRecovery(
  store: PipelineStorePort,
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation
): Promise<Recovery | undefined> {
  const messageId = await readPipelineV2ResponsePin(store, invocation, ports.responseRequest)
  if (!messageId) {
    return undefined
  }
  const candidate = run.candidates.find((value) => value.id === invocation.candidateId)
  const stored = checkpoint(invocation, candidate, messageId)
  if (stored && (await ports.responseSettled?.(invocation, observed(stored), candidate))) {
    if (stored.state === 'result') {
      await validatePipelineV2ResponseCandidate(
        ports,
        run,
        invocation,
        stored.response,
        stored.response.observation
      )
    }
    return stored
  }
  const recovered = await readLiveResponse(
    ports,
    run,
    invocation,
    messageId,
    candidate?.sourceRevision
  )
  if (invocation.candidateId || invocation.responseInterruptionConfirmed) {
    if (!stored) {
      throw new Error('pipeline_response_candidate_changed')
    }
    assertSameResponse(invocation, candidate, stored, recovered)
    return stored
  }
  return recovered
}

async function readLiveResponse(
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  messageId: string,
  candidateSource?: string
): Promise<Recovery> {
  if (!ports.response || !ports.completeResponse) {
    throw new Error('pipeline_response_observer_unavailable')
  }
  const response = await ports.response(invocation, messageId)
  if (response.observation?.requestMessageId !== messageId) {
    throw new Error('pipeline_response_outcome_unknown')
  }
  if (
    response.state !== 'completed' ||
    !response.observation ||
    response.observation.category !== 'result'
  ) {
    if (response.state === 'interrupted' && response.observation && !invocation.candidateId) {
      return { state: 'interrupted', observation: response.observation }
    }
    throw new Error('pipeline_response_outcome_unknown')
  }
  const sourceRevision = await readPipelineV2ResponseSource(ports, run, invocation, candidateSource)
  const result = response.result
  const observation = classifyPipelineV2ResultObservation(
    run,
    invocation,
    result,
    pinsWorkflowModelResultSource(run.id)
      ? { ...response.observation, workflowResultSourceRevision: sourceRevision }
      : response.observation
  )
  if (observation.category === 'malformed_result') {
    if (invocation.responseInterruptionConfirmed && !invocation.candidateId) {
      return { state: 'interrupted', observation }
    }
    throw new Error(observation.validationErrors![0].message)
  }
  return {
    state: 'result',
    response: { sourceRevision, result, observation }
  }
}

export async function finishPipelineV2ResponseRecovery(
  store: PipelineStorePort,
  ports: PipelineV2Ports,
  run: PipelineV2Run,
  origin: 'pump' | 'reconcile' = 'reconcile'
): Promise<PipelineV2Run> {
  const invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
  if (!invocation) {
    return run
  }
  const messageId = await readPipelineV2ResponsePin(store, invocation, ports.responseRequest)
  if (!messageId) {
    return run
  }
  try {
    const candidate = run.candidates.find((value) => value.id === invocation.candidateId)
    const stored = checkpoint(invocation, candidate, messageId)
    if (!stored) {
      throw new Error('pipeline_response_candidate_changed')
    }
    const observation = observed(stored)
    if (!(await ports.responseSettled?.(invocation, observation, candidate))) {
      const recovered = await readLiveResponse(
        ports,
        run,
        invocation,
        messageId,
        candidate?.sourceRevision
      )
      assertSameResponse(invocation, candidate, stored, recovered)
      await ports.completeResponse!(invocation, observation, candidate)
    }
    if (stored.state === 'interrupted') {
      return await commitPipelineV2ResponseState(store, run, {
        kind: 'interrupted',
        invocationId: invocation.id,
        reason: `pipeline_response_${observation.category}`
      })
    }
    if (run.state === 'reconciliation_required') {
      const rearmed = await commitPipelineV2ResponseState(store, run, {
        kind: 'reconcile',
        invocationId: invocation.id,
        response: stored.response
      })
      if (rearmed.revision !== run.revision + 1 || rearmed.activeInvocationId !== invocation.id) {
        return rearmed
      }
      run = rearmed
    }
    return await adoptPipelineV2ResponseCandidate(
      store,
      ports,
      run,
      invocation,
      candidate!,
      observation
    )
  } catch (error) {
    const held = await holdPipelineV2Response(store, run, invocation.id, error)
    if (origin === 'pump') {
      return held
    }
    throw error
  }
}
