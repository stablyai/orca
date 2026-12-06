import { randomUUID } from 'node:crypto'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceInstanceId } from '../../../ipc/worktrees/folder-workspace-model'
import { migrateWorkspaceSessionWorktreeIdentity } from '../../tracking-repos/worktree-identity-session-migration'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type WorkspaceSessionPartition = NonNullable<PersistedState['workspaceSession']>

export type FolderWorkspaceMigrationState = Pick<PersistedState, 'worktreeMeta'> &
  Partial<
    Pick<
      PersistedState,
      | 'workspaceSession'
      | 'workspaceSessionsByHostId'
      | 'workspaceLineageByChildKey'
      | 'worktreeLineageById'
    >
  >

function remapRecordKey<T>(
  record: Record<string, T> | undefined,
  oldKey: string,
  newKey: string
): void {
  if (!record || !Object.hasOwn(record, oldKey) || Object.hasOwn(record, newKey)) {
    return
  }
  record[newKey] = record[oldKey]
  delete record[oldKey]
}

function remapSessionPartition(
  session: WorkspaceSessionPartition | undefined,
  oldKey: string,
  worktreeId: string,
  newWorkspaceKey: ReturnType<typeof worktreeWorkspaceKey>
): WorkspaceSessionPartition | undefined {
  if (!session) {
    return session
  }
  const migrated = migrateWorkspaceSessionWorktreeIdentity(session, oldKey, worktreeId)
  let next = migrated ?? session
  if (next.activeWorkspaceKey === oldKey) {
    next = next === session ? { ...session } : next
    next.activeWorkspaceKey = newWorkspaceKey
  }
  if (
    next.tabListChangedAtByWorktree &&
    Object.hasOwn(next.tabListChangedAtByWorktree, oldKey) &&
    !Object.hasOwn(next.tabListChangedAtByWorktree, worktreeId)
  ) {
    next = next === session ? { ...session } : next
    const updated = { ...next.tabListChangedAtByWorktree }
    updated[worktreeId] = updated[oldKey]
    delete updated[oldKey]
    next.tabListChangedAtByWorktree = updated
  }
  return next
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
    priorWorktreeIds: [folderWorkspaceKey(workspace.id)],
    ...(hasDistinctRoot ? { taskFolderRoot: workspace.folderPath } : {}),
    ...(workspace.taskFolderMembers ? { taskFolderMembers: workspace.taskFolderMembers } : {})
  }
  state.worktreeMeta = worktreeMeta

  const oldKey = folderWorkspaceKey(workspace.id)
  const newWorkspaceKey = worktreeWorkspaceKey(worktreeId)
  if (state.workspaceSession) {
    state.workspaceSession = remapSessionPartition(
      state.workspaceSession,
      oldKey,
      worktreeId,
      newWorkspaceKey
    )
  }
  if (state.workspaceSessionsByHostId) {
    for (const [hostId, partition] of Object.entries(state.workspaceSessionsByHostId)) {
      const remapped = remapSessionPartition(partition, oldKey, worktreeId, newWorkspaceKey)
      if (remapped && remapped !== partition) {
        state.workspaceSessionsByHostId[hostId] = remapped
      }
    }
  }
  remapRecordKey(state.workspaceLineageByChildKey, oldKey, newWorkspaceKey)
  if (state.workspaceLineageByChildKey) {
    for (const entry of Object.values(state.workspaceLineageByChildKey)) {
      if (entry.parentWorkspaceKey === oldKey) {
        entry.parentWorkspaceKey = newWorkspaceKey
      }
    }
  }
  remapRecordKey(state.worktreeLineageById, oldKey, worktreeId)
  if (state.worktreeLineageById) {
    for (const entry of Object.values(state.worktreeLineageById)) {
      if (entry.parentWorktreeId === oldKey) {
        entry.parentWorktreeId = worktreeId
      }
    }
  }
  return worktreeId
}
