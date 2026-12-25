// The WSL-backed projects (repos and folder workspaces) the usage snapshot counts.
import type { Store } from '../persistence/loading-store/store'
import type { StorePartsPick } from '../persistence/loading-store/store-parts'
import type { Repo } from '../../shared/repository/repo-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { resolveFolderWorkspaceRowHost } from '../../shared/folder-workspaces/folder-workspace-execution-host'
import {
  resolveLocalLaunchScopeRuntime,
  resolveLocalWorkspaceRuntime
} from '../workspaces/execution-host/local-project-runtime-resolution'
import {
  classifyLocalWslProject,
  classifyWslHostProject,
  type WslUsageProject
} from './wsl-usage-snapshot'

export type WslUsageStore = Pick<
  Store,
  'getRepos' | 'getProjects' | 'getFolderWorkspaces' | 'getProjectGroups'
> &
  StorePartsPick<{ hostRepoCatalogSnapshots: 'getHostRepoCatalogSnapshots' }> & {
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
