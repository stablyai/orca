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

/** `distro\0id` and `distro\0folder` keys of the rows on a WSL host, per moved-project kind. */
type HostRowIndex = Record<WslMovedProject['kind'], { ids: Set<string>; folders: Set<string> }>

// Keyed on the four inputs themselves, never the caller's object, so an edited catalog misses.
let cachedIndex: {
  repos: WslMovedHostRowCatalog['repos']
  folders: WslMovedHostRowCatalog['folderWorkspaces']
  projectGroups: WslMovedHostRowCatalog['projectGroups']
  runtimeEnvironments: WslMovedHostRowCatalog['runtimeEnvironments']
  index: HostRowIndex
} | null = null

/** Whether the project's distro host lists it (by id, or by folder after a re-add under a new id). */
export function wslMovedProjectHasIndexedHostRow(
  catalog: WslMovedHostRowCatalog,
  project: WslMovedProject
): boolean {
  const index = hostRowIndex(catalog)[project.kind]
  const distro = project.distro.toLowerCase()
  const folder = wslMovedProjectLinuxPath(project)
  return (
    index.ids.has(`${distro}\0${project.id}`) ||
    (folder !== null && index.folders.has(`${distro}\0${folder}`))
  )
}

// Built once per catalog, so tab churn and many moved entries reuse it instead of rescanning rows.
function hostRowIndex(catalog: WslMovedHostRowCatalog): HostRowIndex {
  const folderWorkspaces = selectFolderWorkspaces(catalog)
  if (
    cachedIndex?.repos === catalog.repos &&
    cachedIndex.folders === folderWorkspaces &&
    cachedIndex.projectGroups === catalog.projectGroups &&
    cachedIndex.runtimeEnvironments === catalog.runtimeEnvironments
  ) {
    return cachedIndex.index
  }
  const distroByEnvironment = new Map<string, string>()
  for (const environment of catalog.runtimeEnvironments) {
    if (!distroByEnvironment.has(environment.id)) {
      distroByEnvironment.set(
        environment.id,
        isWslHostRuntimeEnvironment(environment)
          ? environment.orcadDeployment.distro.toLowerCase()
          : ''
      )
    }
  }
  const index: HostRowIndex = {
    repo: { ids: new Set(), folders: new Set() },
    folder: { ids: new Set(), folders: new Set() }
  }
  const distroOf = (hostId: string): string | undefined => {
    const host = parseExecutionHostId(hostId)
    return host?.kind === 'runtime'
      ? distroByEnvironment.get(host.environmentId) || undefined
      : undefined
  }
  const key = (distro: string, value: string): string => `${distro}\0${value}`
  for (const repo of catalog.repos) {
    const distro = distroOf(getRepoExecutionHostId(repo))
    if (!distro) {
      continue
    }
    index.repo.ids.add(key(distro, repo.id))
    if (isFolderRepo(repo)) {
      // Add on host registers a folder as a folder-kind repo. It never stands for a Git project by
      // folder: a replacement without Git must not hide the Git project's entry.
      index.folder.ids.add(key(distro, repo.id))
      index.folder.folders.add(key(distro, normalizePosixPath(repo.path)))
    } else {
      index.repo.folders.add(key(distro, normalizePosixPath(repo.path)))
    }
  }
  for (const folder of folderWorkspaces) {
    const distro = distroOf(getFolderWorkspaceHostId(folder, catalog.projectGroups))
    if (distro) {
      index.folder.ids.add(key(distro, folder.id))
      index.folder.folders.add(key(distro, normalizePosixPath(folder.folderPath)))
    }
  }
  cachedIndex = {
    repos: catalog.repos,
    folders: folderWorkspaces,
    projectGroups: catalog.projectGroups,
    runtimeEnvironments: catalog.runtimeEnvironments,
    index
  }
  return index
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
  return environment &&
    isWslHostRuntimeEnvironment(environment) &&
    environment.orcadDeployment.distro.toLowerCase() === project.distro.toLowerCase()
    ? project
    : null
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
