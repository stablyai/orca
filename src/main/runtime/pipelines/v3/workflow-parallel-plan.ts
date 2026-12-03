import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import { workflowParallelCommandEntries } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { projectWorkflowOperation } from './workflow-operation-plan'

export function lowerWorkflowParallel(
  envelope: WorkflowEnvelope,
  at: 'admission' | 'resume' = 'admission'
) {
  const { key } = envelope.body
  const { stage, extension, entries } = workflowParallelCommandEntries(envelope.body, at)
  const commands = new Map(entries.map((entry) => [entry.operation.id, entry]))
  const projected = projectWorkflowOperation(stage.id, { kind: 'finish' })
  const definition = compilePipelineV2({
    schemaVersion: 2,
    id: key.id,
    projectId: key.projectId,
    version: String(key.version),
    title: key.id.slice(0, 120),
    description: '',
    entryStageId: stage.id,
    completionPolicy: { kind: 'workflow_complete' },
    limits: { maxInvocations: 1, maxDiscussionTurns: 1 },
    stages: [
      {
        ...projected,
        expectedResult: 'Verified Command branch receipts',
        ownerGate: { enabled: stage.acceptance.ownerGate, reworkTargetStageId: stage.id }
      }
    ]
  })
  return { stage, extension, commands, definition }
}
