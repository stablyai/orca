import type { AppState } from '../types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { rebasePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { windowsDrivePathToLinux } from '../../../../shared/file-access/wsl-paths'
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
  /** Asked about the old folder's files; null while the host lists no workspace of the project. */
  workspace: { key: string; path: string } | null
  /** The old folder on the host, whether or not a workspace is there; null when its place is unknown. */
  folderPath: string | null
}

/** Where a moved project's old folder is on its host. Null once the host is not registered. */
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
    path === null
      ? undefined
      : (workspaces.find((workspace) => workspace.path === path) ??
        // Windows drives ignore letter case, so the old folder's may differ from the host's.
        (/^\/mnt\/[a-z]\//i.test(path)
          ? workspaces.find((workspace) => workspace.path.toLowerCase() === path.toLowerCase())
          : undefined))
  const ofProject = workspaces.find(({ projectId }) => projectId === project.id)
  const projectPath =
    wslMovedPathInDistro(project.path, project.distro) ??
    (project.kind === 'folder' ? ofProject?.path : hostRepos.get(project.id)?.path) ??
    null
  const oldFolderPath =
    wslMovedPathInDistro(oldRoot, project.distro) ??
    // Only this computer knows a mapped drive's letter, so go by the project's own folder.
    (projectPath === null ? null : rebasePathInsideRoot(oldRoot, project.path, projectPath)) ??
    windowsDrivePathToLinux(oldRoot)
  const atOldFolder = at(oldFolderPath)
  const found = atOldFolder ?? at(projectPath) ?? ofProject
  return {
    environmentId: environment.id,
    workspace: found ? { key: found.key, path: found.path } : null,
    folderPath: atOldFolder?.path ?? oldFolderPath
  }
}
