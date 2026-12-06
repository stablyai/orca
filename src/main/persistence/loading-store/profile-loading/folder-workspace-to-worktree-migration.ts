import { randomUUID } from 'node:crypto'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceInstanceId } from '../../../ipc/worktrees/folder-workspace-model'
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
  const instanceUuid = UUID_RE.test(workspace.id) ? workspace.id : randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(anchorRepo, instanceUuid)
  const normalizedParent = normalizeRuntimePathForComparison(anchorRepo.path)
  const hasDistinctRoot =
    normalizeRuntimePathForComparison(workspace.folderPath) !== normalizedParent
  const oldKey = folderWorkspaceKey(workspace.id)
  const worktreeMeta = state.worktreeMeta ?? {}
  worktreeMeta[worktreeId] = {
    instanceId: instanceUuid,
    projectId,
    ...(setupId ? { projectHostSetupId: setupId } : {}),
    hostId: getRepoExecutionHostId(anchorRepo),
    displayName: workspace.name,
    displayNameIsPinned: true,
    comment: workspace.comment,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: workspace.isArchived,
    isUnread: workspace.isUnread,
    isPinned: workspace.isPinned,
    sortOrder: workspace.sortOrder,
    ...(workspace.manualOrder !== undefined ? { manualOrder: workspace.manualOrder } : {}),
    ...(workspace.workspaceStatus ? { workspaceStatus: workspace.workspaceStatus } : {}),
    ...(workspace.createdWithAgent ? { createdWithAgent: workspace.createdWithAgent } : {}),
    lastActivityAt: workspace.lastActivityAt,
    createdAt: workspace.createdAt,
    ...(workspace.diffComments ? { diffComments: workspace.diffComments } : {}),
    ...(workspace.linkedItems ? { linkedItems: workspace.linkedItems } : {}),
    ...(workspace.linkedTask ? { linkedWorkItem: workspace.linkedTask } : {}),
    ...(workspace.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: workspace.linkedTaskSourceContext }
      : {}),
    ...(workspace.externalConversations
      ? { externalConversations: workspace.externalConversations }
      : {}),
    priorWorktreeIds: [oldKey],
    ...(hasDistinctRoot ? { taskFolderRoot: workspace.folderPath } : {}),
    ...(workspace.taskFolderMembers ? { taskFolderMembers: workspace.taskFolderMembers } : {})
  }
  state.worktreeMeta = worktreeMeta
  state.worktreeLineageById ??= {}
  state.workspaceLineageByChildKey ??= {}
  migrateWorktreeIdentity(state as PersistedState, oldKey, worktreeId)
  return worktreeId
}
