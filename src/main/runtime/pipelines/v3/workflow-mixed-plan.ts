import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import { workflowMixedStages } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import { projectWorkflowModel } from './workflow-model-plan'
import { projectWorkflowOperation } from './workflow-operation-plan'
import {
  isWorkflowCommandProfile,
  workflowCommandStages
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { WorkflowContractUnsupported } from '../../../../shared/pipelines/v3/workflow-contract'

export function lowerWorkflowMixed(envelope: WorkflowEnvelope, at: 'admission' | 'resume') {
  const { key } = envelope.body
  const command = isWorkflowCommandProfile(envelope.body.pins)
  const { model, operation } = command
    ? workflowCommandStages(envelope.body, at)
    : workflowMixedStages(envelope.body, at)
  if (!model) {
    throw new WorkflowContractUnsupported('model.pinnedChat@1', at)
  }
  const stages = [
    projectWorkflowModel(
      model,
      { kind: 'stage', stageId: operation.id },
      command && model.resultMode !== 'json'
    ),
    projectWorkflowOperation(operation.id, { kind: 'finish' })
  ]
  const definition = compilePipelineV2({
    schemaVersion: 2,
    id: key.id,
    projectId: key.projectId,
    version: String(key.version),
    title: key.id.slice(0, 120),
    description: '',
    entryStageId: model.id,
    completionPolicy: { kind: 'workflow_complete' },
    limits: { maxInvocations: stages.length, maxDiscussionTurns: 1 },
    stages
  })
  return { definition, stage: model, operation }
}
