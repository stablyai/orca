import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getRepoMainWorktreeId } from '../../../../../shared/worktree/id'
import type { ComposerGroups } from '../composer-groups'

export function resolveComposerAttachmentTarget(
  groups: Pick<
    ComposerGroups,
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
  >
) {
  const { selectedProjectGroup: group } = groups.initialTargetState
  const { selectedRepoExecutionHostId, selectedRepo } = groups.runtimeTargetSelection
  const { connectionId } = groups.workspaceIdentityState
  const { selectedRepoPath } = groups.asyncComposerState

  const hostId = group ? getRepoExecutionHostId(group) : selectedRepoExecutionHostId
  const host = parseExecutionHostId(hostId)
  const repoPath = selectedRepoPath ?? null
  return {
    hostId,
    path: group ? group.parentPath : repoPath,
    // Why: a paired server resolves files.* by worktree id; a bare path never matches one (#16558).
    worktreeId:
      !group && selectedRepo && repoPath
        ? getRepoMainWorktreeId({ ...selectedRepo, path: repoPath })
        : null,
    connectionId: group
      ? host?.kind === 'runtime'
        ? null
        : (group.connectionId ?? null)
      : connectionId,
    runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null
  }
}
