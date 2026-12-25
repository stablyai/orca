import type { AppState } from '../types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'
import { wslMovedPathInDistro, wslMovedProjectHostEnvironment } from './wsl-moved-project-host-row'

export type WslMovedHostCatalog = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups' | 'runtimeEnvironments'
>

export type WslMovedHostWorkspace = {
  environmentId: string
  /** Null while the host lists no workspace of the project. */
  workspace: { key: string; path: string } | null
}

/**
 * The host workspace that stands for a moved project's old folder: the one at the same Linux path,
 * else the project's own (its worktree was removed there). Null once the host is not registered.
 */
export function findWslMovedHostWorkspace(
  catalog: WslMovedHostCatalog,
  project: WslMovedProject,
  oldRoot: string
): WslMovedHostWorkspace | null {
  const environment = wslMovedProjectHostEnvironment(catalog.runtimeEnvironments, project)
  if (!environment) {
    return null
  }
  const hostId = toRuntimeExecutionHostId(environment.id)
  const hostRepos = new Map(
    catalog.repos
      .filter((repo) => getRepoExecutionHostId(repo) === hostId)
      .map((repo) => [repo.id, repo])
  )
  const workspaces = [
    ...Object.values(selectWorktreesByRepo(catalog))
      .flat()
      .filter(
        (worktree) =>
          getWorktreeExecutionHostId(worktree, hostRepos.get(worktree.repoId)) === hostId
      )
      .map(({ id, path, repoId }) => ({ key: id, path, projectId: repoId })),
    ...selectFolderWorkspaces(catalog)
      .filter((folder) => getFolderWorkspaceHostId(folder, catalog.projectGroups) === hostId)
      .map(({ id, folderPath }) => ({
        key: folderWorkspaceKey(id),
        path: folderPath,
        projectId: id
      }))
  ]
  const at = (path: string | null): (typeof workspaces)[number] | undefined =>
    path === null ? undefined : workspaces.find((workspace) => workspace.path === path)
  const projectPath =
    wslMovedPathInDistro(project.path, project.distro) ?? hostRepos.get(project.id)?.path ?? null
  const found =
    at(wslMovedPathInDistro(oldRoot, project.distro)) ??
    at(projectPath) ??
    workspaces.find(({ projectId }) => projectId === project.id)
  return {
    environmentId: environment.id,
    workspace: found ? { key: found.key, path: found.path } : null
  }
}
