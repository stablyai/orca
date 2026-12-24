/**
 * Whether a host row stands for a moved project. Kept apart from wsl-moved-projects.ts so that file
 * stays under the length limit; the rules are exact: the distro's own host, same id or same folder.
 */
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'

export type WslMovedHostRowCatalog = {
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
}

/**
 * Whether the project's distro host lists it, by id or by folder after a re-add under a new id.
 * Only the hide toast asks, once per click, so a plain scan of the rows is enough.
 */
export function wslMovedProjectHasHostRow(
  catalog: WslMovedHostRowCatalog,
  project: WslMovedProject
): boolean {
  const folder = wslMovedProjectLinuxPath(project)
  const sameFolder = (path: string): boolean =>
    folder !== null && normalizePosixPath(path) === folder
  const onDistroHost = (hostId: string): boolean =>
    wslMovedProjectOnHost(project, catalog.runtimeEnvironments, hostId) !== null
  const listsProject = catalog.repos.some((repo) => {
    // Add on host registers a folder as a folder-kind repo. It never stands for a Git project by
    // folder: a replacement without Git must not hide the Git project's entry.
    const sameKind = isFolderRepo(repo) === (project.kind === 'folder')
    const sameRow =
      (repo.id === project.id && (sameKind || project.kind === 'repo')) ||
      (sameKind && sameFolder(repo.path))
    return sameRow && onDistroHost(getRepoExecutionHostId(repo))
  })
  return (
    listsProject ||
    (project.kind === 'folder' &&
      selectFolderWorkspaces(catalog).some(
        (workspace) =>
          (workspace.id === project.id || sameFolder(workspace.folderPath)) &&
          onDistroHost(getFolderWorkspaceHostId(workspace, catalog.projectGroups))
      ))
  )
}

/** The moved project a row on a WSL host stands for: its id, on the host of the distro it moved to. */
export function wslMovedProjectOnHost(
  project: WslMovedProject | null,
  environments: readonly PublicKnownRuntimeEnvironment[],
  hostId: string | null | undefined
): WslMovedProject | null {
  const host = project ? parseExecutionHostId(hostId) : null
  if (!project || host?.kind !== 'runtime') {
    return null
  }
  const environment = environments.find((candidate) => candidate.id === host.environmentId)
  return environment && isWslHostOfDistro(environment, project.distro) ? project : null
}

/** The registered WSL host of the distro the project moved to, listing the project or not. */
export function wslMovedProjectHost(
  environments: readonly PublicKnownRuntimeEnvironment[],
  project: WslMovedProject
): PublicKnownRuntimeEnvironment | null {
  return environments.find((environment) => isWslHostOfDistro(environment, project.distro)) ?? null
}

/** Whether a WSL host of the project's distro is still registered, listing the project or not. */
export function wslMovedProjectHostRegistered(
  environments: readonly PublicKnownRuntimeEnvironment[],
  project: WslMovedProject
): boolean {
  return wslMovedProjectHost(environments, project) !== null
}

function isWslHostOfDistro(environment: PublicKnownRuntimeEnvironment, distro: string): boolean {
  return (
    isWslHostRuntimeEnvironment(environment) &&
    environment.orcadDeployment.distro.toLowerCase() === distro.toLowerCase()
  )
}

/** The moved project's folder inside its distro; null when its old path names no folder there. */
function wslMovedProjectLinuxPath(project: WslMovedProject): string | null {
  const unc = parseWslUncPath(project.path)
  return unc && unc.distro.toLowerCase() === project.distro.toLowerCase()
    ? normalizePosixPath(unc.linuxPath)
    : null
}

// Linux paths are case-sensitive, so only repeated and trailing slashes are folded.
function normalizePosixPath(path: string): string {
  const collapsed = path.replace(/\/+/g, '/')
  return collapsed.length > 1 ? collapsed.replace(/\/$/, '') : collapsed
}
