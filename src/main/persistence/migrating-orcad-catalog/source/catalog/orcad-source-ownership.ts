// Export and subtraction must share repo/folder host attribution or migrated rows can remain behind.
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveFolderWorkspaceHost,
  type FolderWorkspaceHostState
} from '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'

export function repoBelongsToOrcadSource(repo: Repo, targetId: string): boolean {
  if (repo.connectionId === targetId) {
    return true
  }
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'ssh' && host.targetId === targetId
}

export function projectGroupBelongsToOrcadSource(
  group: Pick<ProjectGroup, 'connectionId' | 'executionHostId'>,
  targetId: string
): boolean {
  if (group.connectionId === targetId) {
    return true
  }
  const host = parseExecutionHostId(group.executionHostId)
  return host?.kind === 'ssh' && host.targetId === targetId
}

/** The SSH targets whose migrated source could own this folder: its scope connection, then its resolved host. */
export function orcadSourceTargetIdsForFolder(
  state: FolderWorkspaceHostState,
  workspace: FolderWorkspace,
  groupConnection: string | null | undefined
): (string | null)[] {
  const host = resolveFolderWorkspaceHost(state, workspace.id)
  return [
    workspace.connectionId ?? groupConnection ?? null,
    host.kind === 'ssh' ? host.targetId : null
  ]
}

/** Resolve inferred folder ownership before removing repos. */
export function orcadSourceFolderWorkspaceIds(
  state: FolderWorkspaceHostState,
  targetId: string
): Set<string> {
  const groupConnectionById = new Map(
    state.projectGroups.map((group) => [group.id, group.connectionId])
  )
  const owned = (workspace: FolderWorkspace): boolean =>
    orcadSourceTargetIdsForFolder(
      state,
      workspace,
      groupConnectionById.get(workspace.projectGroupId)
    ).includes(targetId)
  return new Set(state.folderWorkspaces.filter(owned).map((workspace) => workspace.id))
}
