import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '#shared/worktree/id'
import { projectSecretEnvToDelete } from '../../credentials/project-secrets/project-runtime-secret-env'
import type { ProjectRuntimeContextStore } from './project-runtime-context-resolver'

export type WorkspaceSecretEnvStore = Partial<
  Pick<ProjectRuntimeContextStore, 'getProjects' | 'getProjectHostSetups'>
> & {
  getFolderWorkspace?: (
    id: string
  ) =>
    | Pick<
        FolderWorkspace,
        'id' | 'projectId' | 'projectGroupId' | 'executionHostId' | 'connectionId'
      >
    | undefined
  getProjectGroups?: () => readonly ProjectGroup[]
}

export function workspaceSecretEnvToDelete(
  store: WorkspaceSecretEnvStore | undefined,
  location: AgentSessionRecord['location'] | undefined
): readonly string[] {
  if (
    !location ||
    !isNativeLocalLocation(location) ||
    (location.workspaceKind !== 'git-worktree' && location.workspaceKind !== 'folder') ||
    !store?.getProjects
  ) {
    return []
  }
  const scope = parseWorkspaceKey(physicalWorkspaceOf(location.workspaceId))
  let projectId: string | undefined
  if (scope?.type === 'folder') {
    const folder = store.getFolderWorkspace?.(scope.folderWorkspaceId)
    if (
      folder &&
      getFolderWorkspaceHostId(folder, store.getProjectGroups?.() ?? []) ===
        location.executionHostId
    ) {
      projectId = folder.projectId
    }
  } else {
    const workspace = splitWorktreeId(scope?.worktreeId ?? location.workspaceId)
    if (workspace?.repoId) {
      projectId = store
        .getProjectHostSetups?.()
        .find(
          (entry) => entry.repoId === workspace.repoId && entry.hostId === location.executionHostId
        )?.projectId
    }
  }
  const project = projectId
    ? store.getProjects().find((entry) => entry.id === projectId)
    : undefined
  return projectSecretEnvToDelete(project?.config?.secretConnectors)
}
