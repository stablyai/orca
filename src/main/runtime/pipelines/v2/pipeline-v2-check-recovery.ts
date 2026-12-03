import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import type { PipelineV2Mutation } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import {
  pipelineV2CheckCategory,
  pipelineV2CheckIdentity,
  pipelineV2CheckSubmission,
  type CheckPrecondition,
  type PipelineV2CheckEffect,
  type PipelineV2CheckPin
} from './pipeline-v2-check-effect'
import { currentPipelineV2Visit } from './pipeline-v2-routing'
import { transitionPipelineV2 } from './pipeline-v2-state'

export function pipelineV2CheckStage(run: PipelineV2Run, stageId = run.stageId) {
  const stage = run.definition.stages.find((value) => value.id === stageId)
  return stage?.kind === 'checks' ? stage : undefined
}

export function matchesPipelineV2CheckPin(run: PipelineV2Run, pin: PipelineV2CheckPin): boolean {
  return (
    run.activeInvocationId === pin.invocationId &&
    run.currentVisitId === pin.visitId &&
    run.invocations.some(
      (invocation) =>
        invocation.id === pin.invocationId &&
        invocation.visitId === pin.visitId &&
        isPipelineV2CheckInvocation(run, invocation)
    )
  )
}

export function isPipelineV2CheckInvocation(run: PipelineV2Run, invocation: PipelineV2Invocation) {
  return (
    invocation.session?.kind === 'checks' || Boolean(pipelineV2CheckStage(run, invocation.stageId))
  )
}

export type RunPrecondition =
  | CheckPrecondition
  | Pick<PipelineV2Run, 'activeInvocationId' | 'currentVisitId'>

export function matchesPipelineV2Precondition(
  run: PipelineV2Run,
  pin: Exclude<RunPrecondition, string | null>
) {
  return 'currentVisitId' in pin
    ? run.currentVisitId === pin.currentVisitId && run.activeInvocationId === pin.activeInvocationId
    : matchesPipelineV2CheckPin(run, pin)
}

function exactCheckCandidate(run: PipelineV2Run, invocation: PipelineV2Invocation) {
  const visit = currentPipelineV2Visit(run)
  const candidate = run.candidates.find((value) => value.id === invocation.candidateId)
  if (
    !candidate ||
    candidate.id !== visit.candidateIds.at(-1) ||
    candidate.visitId !== visit.id ||
    candidate.invocationId !== invocation.id ||
    candidate.dispatchId !== invocation.dispatchId ||
    candidate.sessionId !== invocation.session?.sessionId ||
    candidate.inputRevision !== invocation.inputRevision ||
    candidate.discussionRevision !== invocation.discussionRevision ||
    candidate.sourceRevision !== invocation.sourceRevision ||
    candidate.summary !== candidate.result.summary ||
    candidate.result.status !== 'result' ||
    candidate.result.evidence?.stage !== 'checks'
  ) {
    return undefined
  }
  const { id, digest, ...body } = candidate
  if (id !== `candidate:${digest}` || digest !== pipelineV2Fingerprint(body)) {
    return undefined
  }
  return { result: candidate.result, results: candidate.result.evidence.results }
}

type CheckRecovery = { kind: 'unknown' | 'interrupted'; reason: string } | { kind: 'settle' }

export function pipelineV2CheckRecovery(
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  effect: PipelineV2CheckEffect | undefined,
  currentSource: string | null
): CheckRecovery {
  const unknown = { kind: 'unknown', reason: 'pipeline_check_process_outcome_unknown' } as const
  const interrupted = { kind: 'interrupted', reason: 'pipeline_checks_incomplete' } as const
  const stage = pipelineV2CheckStage(run, invocation.stageId)
  if (
    !effect ||
    !stage ||
    run.stageId !== stage.id ||
    currentPipelineV2Visit(run).stageId !== stage.id ||
    invocation.visitId !== run.currentVisitId ||
    invocation.purpose !== 'stage' ||
    invocation.dispatchId !== invocation.id ||
    invocation.session?.kind !== 'checks' ||
    invocation.session.sessionId !== 'runtime-checks' ||
    invocation.session.compatibilityKey !== run.definitionDigest
  ) {
    return unknown
  }

  const { process, terminationProof, outcome, ...receiptIdentity } = effect
  const identity = pipelineV2CheckIdentity(run, invocation)
  if (
    process === 'unknown' ||
    pipelineV2Fingerprint(receiptIdentity) !== pipelineV2Fingerprint(identity)
  ) {
    return unknown
  }
  if (process === 'not_started') {
    return outcome.category === 'unknown' && !outcome.results.length
      ? { kind: 'interrupted', reason: 'pipeline_check_not_started' }
      : unknown
  }
  const ids = stage.executor.checkIds
  if (
    !outcome.results.length ||
    outcome.results.some((result, index) => result.id !== ids[index])
  ) {
    return unknown
  }
  const candidate = exactCheckCandidate(run, invocation)
  const category = outcome.category
  if (
    category === 'unknown' ||
    !candidate ||
    (terminationProof === 'windows_tree_stopped' && category === 'passed') ||
    pipelineV2CheckCategory(ids, candidate.results) !== category ||
    pipelineV2Fingerprint(candidate.result) !==
      pipelineV2Fingerprint(pipelineV2CheckSubmission(stage.checkOutcomeMap[category], outcome))
  ) {
    return interrupted
  }
  if (
    currentSource !== invocation.sourceRevision ||
    run.sourceRevision !== invocation.sourceRevision
  ) {
    return { kind: 'interrupted', reason: 'pipeline_source_changed' }
  }
  return { kind: 'settle' }
}

type ReadCheckEffect = (invocationId: string) => PipelineV2CheckEffect | undefined

function assertPipelineV2CheckRetry(run: PipelineV2Run, readEffect: ReadCheckEffect): void {
  if (
    run.activeInvocationId ||
    !['paused', 'waiting_owner'].includes(run.state) ||
    !['blocked', 'interrupted'].includes(run.waitReason ?? '') ||
    !pipelineV2CheckStage(run, run.stageId)
  ) {
    return
  }
  const [invocation, duplicate] = run.invocations.filter(
    (value) => value.visitId === run.currentVisitId
  )
  if (
    !invocation ||
    duplicate ||
    invocation.state !== 'settled' ||
    pipelineV2CheckRecovery(run, invocation, readEffect(invocation.id), null).kind === 'unknown'
  ) {
    throw new Error('pipeline_reconciliation_required')
  }
}

export function transitionPipelineV2WithCheckRecovery(
  run: PipelineV2Run,
  mutation: PipelineV2Mutation,
  readEffect: ReadCheckEffect,
  checkSourceRevision?: string | null
): PipelineV2Run {
  const { command } = mutation
  if (command.kind === 'retry') {
    assertPipelineV2CheckRetry(run, readEffect)
  }
  if (command.kind !== 'reconcile') {
    return transitionPipelineV2(run, mutation)
  }
  const invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
  if (!invocation || !isPipelineV2CheckInvocation(run, invocation)) {
    return transitionPipelineV2(run, mutation)
  }
  if (
    run.state !== 'reconciliation_required' ||
    invocation.id !== command.invocationId ||
    command.response ||
    checkSourceRevision === undefined
  ) {
    throw new Error('pipeline_reconciliation_required')
  }
  const recovery = pipelineV2CheckRecovery(
    run,
    invocation,
    readEffect(invocation.id),
    checkSourceRevision
  )
  if (recovery.kind === 'unknown') {
    throw new Error('pipeline_reconciliation_required')
  }
  if (recovery.kind === 'interrupted') {
    return transitionPipelineV2(run, {
      ...mutation,
      command: { kind: 'interrupted', invocationId: invocation.id, reason: recovery.reason }
    })
  }
  // Commit settlement with the request receipt so replay cannot settle another attempt.
  return transitionPipelineV2(transitionPipelineV2(run, mutation), {
    ...mutation,
    command: { kind: 'settle', invocationId: invocation.id }
  })
}
