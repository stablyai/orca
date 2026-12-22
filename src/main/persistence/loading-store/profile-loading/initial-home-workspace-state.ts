import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { createInitialFolderWorkspaceState } from '../../../../shared/folder-workspaces/initial-folder-workspace-state'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import { migrateLegacyWorktreeMetadata } from '../worktree-metadata/worktree-identity-metadata-migration'
import { mergeWorktreeMetaForWrite } from '../worktree-metadata/worktree-meta-write-normalization'

export function createInitialHomeWorkspaceState(state: PersistedState, repo: Repo): PersistedState {
  const initial = createInitialFolderWorkspaceState(state, repo)
  const worktreeId = getRepoMainWorktreeId(repo)
  initial.worktreeMetaByIdentity = { ...state.worktreeMetaByIdentity }
  initial.worktreeIdentityAliases = { ...state.worktreeIdentityAliases }
  initial.worktreeMeta = {
    ...state.worktreeMeta,
    [worktreeId]: mergeWorktreeMetaForWrite(undefined, {
      ...getProjectHostSetupWorktreeMeta(initial.projectHostSetups, repo),
      displayName: 'My Workspace',
      lastActivityAt: Date.now()
    })
  }
  migrateLegacyWorktreeMetadata(initial, worktreeId, LOCAL_EXECUTION_HOST_ID)
  return initial
}
