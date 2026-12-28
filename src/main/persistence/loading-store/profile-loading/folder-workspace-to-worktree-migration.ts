import { randomUUID } from 'node:crypto'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceInstanceId } from '../../../workspaces/catalog/folder-workspace-model'
import { migrateWorktreeIdentity } from '../../tracking-repos/worktree-identity-migration'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type FolderWorkspaceMigrationState = Pick<PersistedState, 'worktreeMeta'> &
  Partial<
    Pick<
      PersistedState,
      | 'workspaceSession'
      | 'workspaceSessionsByHostId'
      | 'workspaceLineageByChildKey'
      | 'worktreeLineageById'
      | 'crossStoreLineageByChildKey'
      | 'mobileClientTabSelectionsByDeviceId'
    >
  > & {
    ui?: Partial<PersistedState['ui']>
  }

/**
 * Converts a FolderWorkspace row into a native WorktreeMeta entry under `anchorRepo`
 * and remaps open session tabs, layouts, active selection, and lineage from `folder:<id>` to the new worktreeId.
 */
export function migrateFolderWorkspaceToWorktreeMeta(args: {
  state: FolderWorkspaceMigrationState
  workspace: FolderWorkspace
  anchorRepo: Repo
  projectId: string
  setupId?: string
}): string {
  const { state, workspace, anchorRepo, projectId, setupId } = args
  const {
    id,
    projectGroupId: _projectGroupId,
    projectId: _projectId,
    taskFolderExtraRoots: _taskFolderExtraRoots,
    name,
    folderPath,
    connectionId: _connectionId,
    connectionResolved: _connectionResolved,
    executionHostId: _executionHostId,
    linkedTask,
    updatedAt: _updatedAt,
    orcadRetained: _orcadRetained,
    // First-message rename state is folder-title state; project instance ids have no title-rename path.
    pendingFirstAgentMessageRename: _pendingFirstAgentMessageRename,
    firstAgentMessageRenameError: _firstAgentMessageRenameError,
    ...shared
  } = workspace
  // Fails to compile when a new folder-only field would leak into WorktreeMeta.
  shared satisfies Pick<WorktreeMeta, keyof typeof shared>
  const instanceUuid = UUID_RE.test(id) ? id : randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(anchorRepo, instanceUuid)
  const normalizedParent = normalizeRuntimePathForComparison(anchorRepo.path)
  const hasDistinctRoot = normalizeRuntimePathForComparison(folderPath) !== normalizedParent
  const oldKey = folderWorkspaceKey(id)
  const worktreeMeta = state.worktreeMeta ?? {}
  worktreeMeta[worktreeId] = {
    ...shared,
    instanceId: instanceUuid,
    projectId,
    ...(setupId ? { projectHostSetupId: setupId } : {}),
    hostId: getRepoExecutionHostId(anchorRepo),
    displayName: name,
    displayNameIsPinned: true,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    ...(linkedTask ? { linkedWorkItem: linkedTask } : {}),
    priorWorktreeIds: [oldKey],
    ...(hasDistinctRoot ? { taskFolderRoot: folderPath } : {})
  }
  state.worktreeMeta = worktreeMeta
  state.worktreeLineageById ??= {}
  state.workspaceLineageByChildKey ??= {}
  migrateWorktreeIdentity(state, oldKey, worktreeId, false, getRepoExecutionHostId(anchorRepo))
  return worktreeId
}
