import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import {
  WorkflowContractUnsupported,
  type WorkflowEnvelope
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  WORKFLOW_COMPOSITION_CAPABILITY,
  isWorkflowCompositionProfile,
  workflowCommandEntries,
  isWorkflowGroupedProfile
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { projectWorkflowModel, type NativeWorkflowModelStage } from './workflow-model-plan'
import {
  isWorkflowParallelStage,
  workflowParallelMemberIds
} from '../../../../shared/pipelines/v3/workflow-parallel-validation'
import { PARALLEL_SESSION_ID } from './pipeline-parallel-authority'
import { projectWorkflowOperation } from './workflow-operation-plan'

export function lowerWorkflowComposition(envelope: WorkflowEnvelope, at: 'admission' | 'resume') {
  if (!isWorkflowCompositionProfile(envelope.body.pins)) {
    throw new WorkflowContractUnsupported(`${WORKFLOW_COMPOSITION_CAPABILITY}@1`, at)
  }
  const commands = workflowCommandEntries(envelope.body, at)
  const { key, plan } = envelope.body
  const entry = plan.stages.find(({ id }) => id === plan.entryStageId)!
  const models = plan.stages.filter(
    (stage): stage is NativeWorkflowModelStage => stage.kind === 'model'
  )
  const groups = isWorkflowGroupedProfile(envelope.body.pins)
    ? plan.stages.filter(isWorkflowParallelStage)
    : []
  const children = new Set(groups.flatMap(workflowParallelMemberIds))
  const stages = [
    entry,
    ...plan.stages.filter((stage) => stage !== entry && !children.has(stage.id))
  ].map((stage) => {
    const to = stage.edges.find(({ on, when }) => on === 'accepted' && !when)?.to
    const target =
      to && 'stageId' in to
        ? { kind: 'stage' as const, stageId: to.stageId }
        : { kind: 'finish' as const }
    if (isWorkflowParallelStage(stage)) {
      return {
        ...projectWorkflowOperation(stage.id, target),
        expectedResult: 'Verified branch receipts',
        executor: { checkIds: [PARALLEL_SESSION_ID] },
        ownerGate: { enabled: stage.acceptance.ownerGate, reworkTargetStageId: stage.id }
      }
    }
    return stage.kind === 'model'
      ? projectWorkflowModel(stage, target, stage.resultMode !== 'json')
      : projectWorkflowOperation(stage.id, target)
  })
  // Command routing uses the released v3 graph. The native projection carries the fallback.
  const definition = compilePipelineV2(
    {
      schemaVersion: 2,
      id: key.id,
      projectId: key.projectId,
      version: String(key.version),
      title: key.id.slice(0, 120),
      description: '',
      entryStageId: entry.id,
      completionPolicy: { kind: 'workflow_complete' },
      limits: { maxInvocations: Math.min(plan.maxVisits, stages.length), maxDiscussionTurns: 1 },
      stages
    },
    'validated-workflow'
  )
  return { definition, commands, models, entry, groups }
}
