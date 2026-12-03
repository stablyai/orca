import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { Worktree } from '../../../../shared/worktree/types'
import type { PipelineAssociation } from '../../../../shared/pipelines/pipeline-association'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'

type AttachedPipelineWorkspace<Version extends 2 | 3> = Worktree & {
  instanceId: string
  pipeline: Extract<PipelineAssociation, { engineVersion: Version }>
}
export type PipelineWorkspace = AttachedPipelineWorkspace<2>
export type WorkflowWorkspace = AttachedPipelineWorkspace<3>

export function isPipelineWorkspace<Version extends 2 | 3>(
  workspace: Worktree | null | undefined,
  version: Version
): workspace is AttachedPipelineWorkspace<Version> {
  return Boolean(
    workspace?.instanceId &&
    workspace.pipeline &&
    'engineVersion' in workspace.pipeline &&
    workspace.pipeline.engineVersion === version &&
    workspace.pipeline.projectId === workspace.repoId
  )
}
export function usePipelineWorkspace<Version extends 2 | 3>(
  worktreeId: string | null | undefined,
  enabled: boolean,
  version: Version
): AttachedPipelineWorkspace<Version> | null {
  const workspace = useLocalPipelineWorktree(worktreeId, enabled)
  return isPipelineWorkspace(workspace, version) ? workspace : null
}

export function useLocalPipelineWorktree(worktreeId: string | null | undefined, enabled: boolean) {
  return useAppStateValue((state) => {
    if (
      !enabled ||
      !worktreeId ||
      getKnownExecutionHostIdForWorktree(state, worktreeId) !== 'local'
    ) {
      return null
    }
    return selectWorkspaceByHostTarget(
      state,
      hostWorktreeTarget({ id: worktreeId, hostId: 'local' })
    )
  })
}
