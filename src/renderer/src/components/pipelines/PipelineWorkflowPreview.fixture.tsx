import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  compileWorkflow,
  EMPTY_WORKFLOW_REGISTRY,
  NATIVE_WORKFLOW_PROFILE
} from '../../../../shared/pipelines/v3/workflow-compiler'
import { diffWorkflowPlan } from '../../../../shared/pipelines/v3/workflow-preview'
import type { WorkflowDraft } from '../../../../shared/pipelines/v3/workflow-contract'
import type { DataSchema } from '../../../../shared/pipelines/v3/data-schema'
import { PipelineWorkflowPreview } from './PipelineWorkflowPreview'

const empty: DataSchema = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false
}
const parameter = {
  type: 'object',
  properties: { depth: { type: 'integer', minimum: 1 } },
  required: [],
  additionalProperties: false
} as const
const common = {
  maxVisits: 1,
  acceptance: { ownerGate: false },
  recovery: { unknown: 'reconcile', interrupted: 'ownerRetry' },
  inputs: {},
  inputSchema: empty,
  outputSchema: empty
} as const
const draft: WorkflowDraft = {
  projectId: 'fixture-project',
  draftId: 'verify-draft',
  draftRevision: 7,
  releaseId: 'verify',
  compilerProfile: NATIVE_WORKFLOW_PROFILE.id,
  operations: {},
  plan: {
    $defs: {},
    inputSchema: { ...parameter, required: [] },
    outputSchema: { ...empty, required: [] },
    outputs: {},
    workspaceIsolation: 'reuseRunWorkspace',
    completionPolicy: 'workflow_complete',
    entryStageId: 'verify',
    maxVisits: 2,
    stages: [
      {
        ...common,
        id: 'verify',
        kind: 'model',
        independent: false,
        evidenceProtocol: 'pinned-chat@1',
        executor: { agent: 'codex', model: { kind: 'default' }, session: { kind: 'fresh' } },
        prompt: 'Inspect the change.',
        inputSchema: { ...parameter, required: ['depth'] },
        inputs: { depth: { from: 'runInput', key: 'depth', default: 1 } },
        edges: [{ id: 'review-next', on: 'accepted', to: { stageId: 'review' } }]
      },
      {
        ...common,
        id: 'review',
        kind: 'model',
        independent: true,
        executor: {
          agent: 'codex',
          model: { kind: 'default' },
          session: { kind: 'reuse', groupId: 'review-only' }
        },
        evidenceProtocol: 'pinned-chat@1',
        prompt: 'Summarize the verified change.',
        acceptance: { ownerGate: true },
        edges: [{ id: 'done', on: 'accepted', to: { end: 'completed' } }]
      }
    ]
  }
}
const envelope = compileWorkflow(draft, 1, NATIVE_WORKFLOW_PROFILE, EMPTY_WORKFLOW_REGISTRY)

export const review = defineFixture({
  width: 720,
  render: () => (
    <PipelineWorkflowPreview
      preview={{
        contractVersion: 3,
        previewId: 'fixture-preview',
        plan: envelope.body.plan,
        changes: diffWorkflowPlan(undefined, envelope),
        receipt: {
          projectId: draft.projectId,
          draftId: draft.draftId,
          draftRevision: draft.draftRevision,
          compilerProfile: draft.compilerProfile,
          compiledDigest: envelope.digest,
          registrySnapshotDigest: EMPTY_WORKFLOW_REGISTRY.digest,
          key: envelope.body.key
        },
        stages: [
          {
            stageId: 'verify',
            state: 'available',
            executor: 'test',
            target: 'local · /workspaces/verify'
          },
          {
            stageId: 'review',
            state: 'unavailable',
            executor: 'codex · fixture-model · own',
            target: 'local · /workspaces/verify',
            reason: 'pipeline_model_execution_unavailable'
          }
        ]
      }}
    />
  )
})
