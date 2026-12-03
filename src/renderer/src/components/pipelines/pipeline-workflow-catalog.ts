import type { WorkflowReleaseSummary } from '../../../../shared/pipelines/v3/workflow-release-summary'
import type {
  WorkflowPlan,
  WorkflowEnvelope
} from '../../../../shared/pipelines/v3/workflow-contract'
import { callPipelineRpc } from './pipeline-api'

export type WorkflowDraftPage = { draftIds: string[]; next?: string }
export type WorkflowReleasePage = {
  releases: WorkflowReleaseSummary[]
  next?: { id: string; version: number }
}

export type WorkflowRelease = Pick<WorkflowReleaseSummary, 'key' | 'digest'> & {
  plan: WorkflowPlan
  pins: WorkflowEnvelope['body']['pins']
  commands?: WorkflowEnvelope['body']['commands']
  workspaceCreate?: { available: true } | { available: false; reason: string }
}

export function readWorkflowReleases(
  projectId: string,
  runtimeId?: string,
  after?: WorkflowReleasePage['next']
) {
  return callPipelineRpc<WorkflowReleasePage>('pipeline.v3.template.listReleases', {
    projectId,
    expectedRuntimeId: runtimeId,
    after
  })
}

export function readWorkflowRelease(
  pin: Pick<WorkflowReleaseSummary, 'key' | 'digest'>,
  runtimeId?: string,
  forWorkspaceCreate?: true
) {
  return callPipelineRpc<WorkflowRelease>('pipeline.v3.template.release', {
    key: pin.key,
    digest: pin.digest,
    projectId: pin.key.projectId,
    expectedRuntimeId: runtimeId,
    forWorkspaceCreate
  })
}
