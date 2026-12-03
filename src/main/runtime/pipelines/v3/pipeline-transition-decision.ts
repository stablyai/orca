import { evaluatePipelineEdges } from '../../../../shared/pipelines/v3/pipeline-condition-evaluator'
import {
  PIPELINE_CONDITION_EVALUATOR,
  supportsPipelineRouting,
  type PipelineRoutingPins,
  type PipelineRoutingPlan,
  type PipelineRoutingStage
} from '../../../../shared/pipelines/v3/pipeline-conditions'
import type {
  PipelineAcceptedOutput,
  PipelineCompletionFact,
  PipelineDecisionRecord,
  PipelineDecisionSubject,
  PipelineHoldReason,
  PipelineRoutingFact
} from '../../../../shared/pipelines/v3/pipeline-decision-record'
import { isOperationObject } from './pipeline-operation-contract'

export type PipelineTransitionFact =
  | { state: 'accepted'; pin: PipelineAcceptedOutput; output: unknown }
  | Exclude<PipelineRoutingFact, { state: 'accepted' }>

type Visit = { id: string; stageId: string }
type TransitionInput<Schema> = {
  subject: PipelineDecisionSubject
  pins: PipelineRoutingPins
  plan: PipelineRoutingPlan<Schema>
  visits: readonly Visit[]
  inputs: PipelineDecisionRecord['inputs']
  fact: PipelineTransitionFact
}

export type PipelineTransitionData<Schema> = {
  digest(value: unknown): string
  validateOutput(schema: Schema, value: Record<string, unknown>): void
}

export function pipelineEntryBudget<Schema>(
  plan: PipelineRoutingPlan<Schema>,
  visits: readonly Visit[],
  stageId: string
) {
  const stage = plan.stages.find(({ id }) => id === stageId)
  if (!stage) {
    throw new Error('pipeline_invalid_target')
  }
  const budget = {
    totalVisits: visits.length,
    stageVisits: visits.filter((visit) => visit.stageId === stageId).length,
    maxVisits: plan.maxVisits,
    stageMaxVisits: stage.maxVisits
  }
  return {
    budget,
    allowed: budget.totalVisits < budget.maxVisits && budget.stageVisits < budget.stageMaxVisits
  }
}

function hold(reason: PipelineHoldReason, edgeId: string | null = null) {
  return { kind: 'hold' as const, reason, edgeId }
}

function acceptedOutput<Schema>(
  stage: PipelineRoutingStage<Schema>,
  fact: Extract<PipelineTransitionFact, { state: 'accepted' }>,
  data: PipelineTransitionData<Schema>
) {
  const { output, pin } = fact
  try {
    if (!isOperationObject(output)) {
      return { reason: 'invalid_output' as const }
    }
    const digest = data.digest(output)
    data.validateOutput(stage.outputSchema, output)
    return digest === pin.outputDigest
      ? { record: output }
      : { reason: 'output_digest_mismatch' as const }
  } catch {
    return { reason: 'invalid_output' as const }
  }
}

export function decidePipelineTransition<Schema>(
  input: TransitionInput<Schema>,
  data: PipelineTransitionData<Schema>,
  complete: () => PipelineCompletionFact
): PipelineDecisionRecord {
  const { subject, plan, visits, pins, fact, inputs } = input
  const stage = plan.stages.find(({ id }) => id === subject.stageId)
  if (!stage || !visits.some(({ id, stageId }) => id === subject.visitId && stageId === stage.id)) {
    throw new Error('pipeline_visit_conflict')
  }
  const initial = {
    schemaVersion: 1 as const,
    subject,
    router: pins.router,
    conditionEvaluator: pins.conditionEvaluator,
    inputs,
    tested: [],
    budget: null,
    completion: null
  }
  if (fact.state === 'hold') {
    return { ...initial, fact, decision: hold(fact.reason) }
  }
  const stopped = (reason: PipelineHoldReason): PipelineDecisionRecord => ({
    ...initial,
    fact: {
      state: 'hold',
      reason,
      output: null,
      ...(fact.state === 'accepted' && { rejectedOutput: fact.pin })
    },
    decision: hold(reason)
  })
  if (
    !supportsPipelineRouting(pins) ||
    (pins.conditionEvaluator !== PIPELINE_CONDITION_EVALUATOR &&
      stage.edges.some(({ when }) => when))
  ) {
    return stopped('unsupported_evaluator')
  }
  if (subject.invocationId === null || inputs.boundInputDigest === null) {
    return stopped('unconfirmed')
  }
  const accepted = fact.state === 'accepted' ? acceptedOutput(stage, fact, data) : undefined
  if (accepted?.reason) {
    return stopped(accepted.reason)
  }
  const { tested, result } = evaluatePipelineEdges(
    stage.edges,
    accepted ? { state: 'accepted', output: accepted.record } : { state: 'failed' }
  )
  const evaluated = {
    ...initial,
    tested,
    fact: fact.state === 'accepted' ? { state: 'accepted' as const, output: fact.pin } : fact
  }
  if (result.kind === 'hold') {
    return { ...evaluated, decision: result }
  }
  if (result.kind === 'failed') {
    return { ...evaluated, decision: { kind: 'terminal', edgeId: null, end: 'failed' } }
  }
  const { id: edgeId, to } = result.edge
  if ('stageId' in to) {
    const { allowed, budget } = pipelineEntryBudget(plan, visits, to.stageId)
    return {
      ...evaluated,
      budget,
      decision: allowed
        ? { kind: 'next', edgeId, stageId: to.stageId }
        : hold('visit_limit', edgeId)
    }
  }
  if (to.end === 'failed') {
    return { ...evaluated, decision: { kind: 'terminal', edgeId, end: to.end } }
  }
  if (fact.state === 'failed') {
    return { ...evaluated, decision: hold('invalid_plan', edgeId) }
  }
  const completion = complete()
  return {
    ...evaluated,
    completion,
    decision:
      completion.state === 'approved'
        ? { kind: 'terminal', edgeId, end: 'completed' }
        : hold('completion', edgeId)
  }
}
