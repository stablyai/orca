import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type {
  PipelineV2CompiledStage,
  PipelineV2CompiledTarget
} from '../../../../shared/pipelines/v2/pipeline-v2-contracts'
import {
  WORKFLOW_OPERATION_MARKER,
  isWorkflowMixedRun
} from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import {
  PIPELINE_CONDITION_EVALUATOR,
  supportsPipelineRouting,
  type PipelineEdge
} from '../../../../shared/pipelines/v3/pipeline-conditions'
import {
  WorkflowContractUnsupported,
  type WorkflowEnvelope
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  isWorkflowCommandProfile,
  isWorkflowCompositionRun,
  workflowCommandStages
} from '../../../../shared/pipelines/v3/workflow-command-profile'

function isProjectedOperation(stage: PipelineV2CompiledStage) {
  return (
    stage.kind === 'checks' &&
    stage.executor.checkIds.length === 1 &&
    stage.executor.checkIds[0] === WORKFLOW_OPERATION_MARKER
  )
}

export function isWorkflowOperationRun(run: PipelineV2Run): boolean {
  if (isWorkflowMixedRun(run.id) || isWorkflowCompositionRun(run.id)) {
    return run.definition.stages.some(
      (stage) => stage.id === run.stageId && isProjectedOperation(stage)
    )
  }
  return (
    /^v3-operation:[0-9a-f]{48}$/.test(run.id) &&
    run.definition.stages.length > 0 &&
    run.definition.stages.every(isProjectedOperation)
  )
}

export function assertWorkflowOperationCommand(run: PipelineV2Run, command: PipelineV2Command) {
  if (
    isWorkflowOperationRun(run) &&
    !['reserve', 'uncertain'].includes(command.kind) &&
    !(
      (isWorkflowMixedRun(run.id) || isWorkflowCompositionRun(run.id)) &&
      !run.activeInvocationId &&
      ['pause', 'resume'].includes(command.kind)
    )
  ) {
    throw new WorkflowContractUnsupported('operation.nativeControl@1', 'resume')
  }
}

function completes({ when, to }: PipelineEdge): boolean {
  return !when && 'end' in to && to.end === 'completed'
}

export function operationWorkflowStages(
  { plan, pins }: WorkflowEnvelope['body'],
  at: 'admission' | 'preview' | 'resume'
) {
  const conditional = pins.conditionEvaluator === PIPELINE_CONDITION_EVALUATOR
  const unsupported = () => new WorkflowContractUnsupported('operation.fixtureWorkflow@1', at)
  const stages = plan.stages.filter((stage) => stage.kind === 'operation')
  const entry = stages.find(({ id }) => id === plan.entryStageId)
  if (
    !entry ||
    !supportsPipelineRouting(pins) ||
    stages.length !== plan.stages.length ||
    stages.length > 2 ||
    plan.maxVisits !== stages.length ||
    stages.some(
      (stage) =>
        stage.maxVisits !== 1 ||
        stage.acceptance.ownerGate ||
        Object.values(stage.inputs).some(({ from }) => from !== 'runInput') ||
        stage.edges.some(
          ({ on, to, when }) => on === 'failed' && (when || 'stageId' in to || to.end !== 'failed')
        )
    )
  ) {
    throw unsupported()
  }
  const second = stages.find(({ id }) => id !== entry.id)
  const accepted = entry.edges.filter(({ on }) => on === 'accepted')
  if (second) {
    const exit = second.edges.filter(({ on }) => on === 'accepted')
    if (exit.length !== 1 || !completes(exit[0])) {
      throw unsupported()
    }
  }
  if (conditional) {
    const [first, fallback] = accepted
    if (
      !second ||
      stages[0] !== entry ||
      accepted.length !== 2 ||
      !first.when ||
      !('stageId' in first.to) ||
      first.to.stageId !== second.id ||
      !completes(fallback)
    ) {
      throw unsupported()
    }
  } else if (
    accepted.length !== 1 ||
    (second
      ? accepted[0].when || !('stageId' in accepted[0].to) || accepted[0].to.stageId !== second.id
      : !completes(accepted[0]))
  ) {
    throw unsupported()
  }
  return { stages, entry }
}

export function lowerWorkflowOperation(envelope: WorkflowEnvelope, at: 'admission' | 'resume') {
  const { key, pins } = envelope.body
  const command = isWorkflowCommandProfile(pins)
    ? workflowCommandStages(envelope.body, at)
    : undefined
  if (command ? command.model : pins.capabilities['operation.argv'] !== 1) {
    throw new WorkflowContractUnsupported('operation.argv@1', at)
  }
  const { stages, entry } = command
    ? { stages: [command.operation], entry: command.operation }
    : operationWorkflowStages(envelope.body, at)
  const definition = compilePipelineV2({
    schemaVersion: 2,
    id: key.id,
    projectId: key.projectId,
    version: String(key.version),
    title: key.id.slice(0, 120),
    description: '',
    entryStageId: entry.id,
    completionPolicy: { kind: 'workflow_complete' },
    limits: { maxInvocations: stages.length, maxDiscussionTurns: 1 },
    stages: stages.map((stage) => {
      // The projection shows stage reachability. Settlement applies the pinned V3 route.
      const to = stage.edges.find(({ on }) => on === 'accepted')?.to
      return projectWorkflowOperation(
        stage.id,
        to && 'stageId' in to ? { kind: 'stage', stageId: to.stageId } : { kind: 'finish' }
      )
    })
  })
  return { definition, stages, entry }
}

export function projectWorkflowOperation(id: string, target: PipelineV2CompiledTarget) {
  return {
    kind: 'checks' as const,
    id,
    title: id.slice(0, 120),
    instructions: '',
    expectedResult: 'Registered operation receipt',
    inputs: { task: true, stageIds: [] },
    ownerGate: { enabled: false, reworkTargetStageId: id },
    maxReentries: 0,
    executor: { checkIds: [WORKFLOW_OPERATION_MARKER] },
    checkOutcomeMap: { passed: 'passed', failed: 'failed' },
    outcomes: [
      {
        id: 'passed',
        title: 'Accepted',
        criterion: 'Operation acceptance receipt',
        target
      },
      {
        id: 'failed',
        title: 'Failed',
        criterion: 'Operation failure receipt',
        target: { kind: 'stage' as const, stageId: id }
      }
    ]
  }
}
