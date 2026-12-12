import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { localMultiRepoFolderRuntimePreference } from '../../../shared/folder-workspaces/folder-workspace-runtime-preference'
import {
  resolveProjectExecutionRuntime,
  type ProjectExecutionRuntimeResolution
} from '../../../shared/execution-host/project-execution-runtime'
import {
  getCachedWslAvailability,
  hasCachedWslAvailability
} from '../../wsl/discovery/wsl-availability'
import { getCachedWslDistros, hasCachedWslDistros } from '../../wsl/discovery/distro-catalog'

type RuntimeSettings = Partial<Pick<GlobalSettings, 'localWindowsRuntimeDefault'>>

export function resolveLocalProjectRuntime(
  store: { getSettings: () => RuntimeSettings },
  project: Pick<Project, 'id' | 'localWindowsRuntimePreference'>,
  settings: RuntimeSettings = store.getSettings(),
  checkWslCache = true
): ProjectExecutionRuntimeResolution {
  const wslAvailable =
    checkWslCache && hasCachedWslAvailability()
      ? (getCachedWslAvailability() ?? undefined)
      : undefined
  const availableWslDistros = checkWslCache && hasCachedWslDistros() ? getCachedWslDistros() : null
  return resolveProjectExecutionRuntime({
    appPlatform: process.platform,
    projectId: project.id,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: settings.localWindowsRuntimeDefault,
    wslAvailable,
    availableWslDistros
  })
}

/** A local multi-repo folder's runtime; undefined for any other folder, which its cwd places. */
export function resolveLocalMultiRepoFolderRuntime(
  store: {
    getSettings?: () => RuntimeSettings
    getProjects?: Store['getProjects']
    getRepos?: Store['getRepos']
    getFolderWorkspaces?: Store['getFolderWorkspaces']
    getProjectGroups?: Store['getProjectGroups']
  },
  folderWorkspaceId: string,
  selectedFolder?: FolderWorkspace
): ProjectExecutionRuntimeResolution | undefined {
  // Call through the store: its methods read their own catalog via `this`.
  if (!store.getSettings || !store.getProjects) {
    return undefined
  }
  const folder = localMultiRepoFolderRuntimePreference(
    {
      folderWorkspaces: store.getFolderWorkspaces?.() ?? [],
      projectGroups: store.getProjectGroups?.() ?? [],
      repos: store.getRepos?.() ?? []
    },
    store.getProjects(),
    folderWorkspaceId,
    selectedFolder
  )
  // 'local-project' is the renderer's id for a runtime resolved without a project. As for a repo,
  // a WSL-share distro ignores possibly stale discovery caches.
  return folder
    ? resolveLocalProjectRuntime(
        { getSettings: () => store.getSettings?.() ?? {} },
        { id: 'local-project', localWindowsRuntimePreference: folder.preference },
        undefined,
        folder.projectChosen || folder.preference.kind !== 'wsl'
      )
    : undefined
}
