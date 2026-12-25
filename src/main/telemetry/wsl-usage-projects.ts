// The WSL-backed projects (repos and folder workspaces) the usage snapshot counts.
import type { Store } from '../persistence/loading-store/store'
import type { Repo } from '../../shared/repository/repo-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { resolveFolderWorkspaceRowHost } from '../../shared/folder-workspaces/folder-workspace-execution-host'
import {
  resolveLocalLaunchScopeRuntime,
  resolveLocalWorkspaceRuntime
} from '../workspaces/execution-host/local-project-runtime-resolution'
import { noWslForMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-verification'
import {
  classifyLocalWslProject,
  classifyWslHostProject,
  isMovedWslRow,
  isOnUnknownDrive,
  type WslUsageProject
} from './wsl-usage-snapshot'

export type WslUsageStore = Pick<
  Store,
  | 'getRepos'
  | 'getProjects'
  | 'getFolderWorkspaces'
  | 'getProjectGroups'
  | 'getAllWorktreeMeta'
  | 'getHostRepoCatalogSnapshots'
> & {
  getSettings: () => Partial<Pick<GlobalSettings, 'localWindowsRuntimeDefault' | 'telemetry'>>
}

export function collectWslProjects(
  store: WslUsageStore,
  gateOpen: boolean,
  readHostDistros: () => Map<string, string>,
  defaultDistro: string | null
): WslUsageProject[] {
  const projects: WslUsageProject[] = []
  let wslHostDistroByEnvironment: Map<string, string> | null = null
  const countHostProject = (
    environmentId: string,
    row: Pick<Repo, 'path' | 'kind'>,
    folderWorkspace?: true
  ) => {
    // Gated-off WSL hosts are never listed or reached, so they don't count as usage either.
    if (!gateOpen) {
      return
    }
    wslHostDistroByEnvironment ??= readHostDistros()
    const distro = wslHostDistroByEnvironment.get(environmentId)
    if (distro) {
      projects.push({ ...classifyWslHostProject(row, distro), folderWorkspace })
    }
  }
  const countLocalProject = (project: WslUsageProject | null, folderWorkspace?: true) => {
    if (project) {
      // Resolve null distro to the default so distinct counts do not invent another distro.
      projects.push({ ...project, distro: project.distro ?? defaultDistro, folderWorkspace })
    }
  }
  const repos = store.getRepos()
  for (const repo of repos) {
    const host = parseExecutionHostId(getRepoExecutionHostId(repo))
    if (!host || host.kind === 'local') {
      countLocalProject(
        classifyLocalWslProject(
          repo,
          { repoId: repo.id },
          resolveLocalWorkspaceRuntime(store, repo, repo.path)
        )
      )
    } else if (host.kind === 'runtime') {
      countHostProject(host.environmentId, repo)
    }
  }
  // Folder workspaces go offline and move like repos (wsl-bridge-offline), so they count alike.
  const folderWorkspaces = store.getFolderWorkspaces()
  const catalog = { folderWorkspaces, projectGroups: store.getProjectGroups(), repos }
  for (const folder of folderWorkspaces) {
    const host = resolveFolderWorkspaceRowHost(catalog, folder)
    const row = { path: folder.folderPath, kind: 'folder' as const }
    if (host.kind === 'local') {
      countLocalProject(
        classifyLocalWslProject(
          { ...row, orcadRetained: folder.orcadRetained },
          { folderWorkspaceId: folder.id },
          resolveLocalLaunchScopeRuntime(store, {
            id: folder.id,
            path: folder.folderPath,
            connectionId: null,
            repo: null,
            folderWorkspace: folder
          })
        ),
        true
      )
    } else if (host.kind === 'runtime') {
      countHostProject(host.environmentId, row, true)
    }
  }
  return projects
}

/** This computer's unmoved repos and folder workspaces. */
export function unmovedLocalRows(store: WslUsageStore): (Pick<Repo, 'path'> & { repo?: Repo })[] {
  const repos = store.getRepos()
  const folderWorkspaces = store.getFolderWorkspaces()
  const catalog = { folderWorkspaces, projectGroups: store.getProjectGroups(), repos }
  return [
    ...repos.flatMap((repo) =>
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      !isMovedWslRow(repo, { repoId: repo.id })
        ? [{ path: repo.path, repo }]
        : []
    ),
    ...folderWorkspaces.flatMap((folder) =>
      resolveFolderWorkspaceRowHost(catalog, folder).kind === 'local' &&
      !isMovedWslRow(folder, { folderWorkspaceId: folder.id })
        ? [{ path: folder.folderPath }]
        : []
    )
  ]
}

/** Local projects on a drive letter whose target Windows never gave; 0 where no WSL can be behind it. */
export function countProjectsOnUnknownDrives(store: WslUsageStore): number {
  return noWslForMappedDrives()
    ? 0
    : unmovedLocalRows(store).filter(({ path }) => isOnUnknownDrive(path)).length
}
