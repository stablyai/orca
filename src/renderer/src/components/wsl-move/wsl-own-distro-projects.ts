import type { AppState } from '@/store/types'
import {
  isLocalWindowsDesktopClient,
  isPairedWebClientWindow
} from '@/app-shell/chrome/desktop-window-chrome'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { wslUncPathSubject } from '../../../../shared/file-access/wsl-paths'
import { resolveFolderWorkspaceHost } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { wslBridgeOfflineMappedDistro } from './wsl-bridge-offline'
import { readWslMappedDriveShare, wslMappedDriveLetterOf } from './wsl-mapped-drive-share-store'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'

type OwnProjectsState = Pick<
  AppState,
  | 'workspaceSessionReady'
  | 'repos'
  | 'projectGroups'
  | 'folderWorkspaces'
  | 'worktreesByRepo'
  | 'runtimeEnvironments'
  | 'wslMovedProjects'
>

/** Whether this computer surely has no project in `distro`, now or moved to its host. */
export function hasNoOwnProjectInWslDistro(state: OwnProjectsState, distro: string): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  if (!isLocalWindowsDesktopClient()) {
    return true
  }
  const key = wslMoveOrchestratorDistroKey(distro)
  const isIt = (name: string): boolean => wslMoveOrchestratorDistroKey(name) === key
  const repos = state.repos.filter(
    (repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  const worktrees = selectWorktreesByRepo(state)
  if (
    !state.workspaceSessionReady ||
    repos.some((repo) => !worktrees[repo.id]) ||
    state.wslMovedProjects.some((project) => isIt(project.distro)) ||
    state.runtimeEnvironments.some(
      (host) => isWslHostRuntimeEnvironment(host) && isIt(host.orcadDeployment.distro)
    )
  ) {
    return false
  }
  const folders = selectFolderWorkspaces(state).filter(
    (folder) =>
      resolveFolderWorkspaceHost(
        { repos: state.repos, projectGroups: state.projectGroups, folderWorkspaces: [folder] },
        folder.id
      ).kind === 'local'
  )
  const paths = [
    ...repos.map((repo) => repo.path),
    ...repos.flatMap((repo) =>
      worktrees[repo.id]
        .filter(({ hostId }) => !hostId || hostId === LOCAL_EXECUTION_HOST_ID)
        .map(({ path }) => path)
    ),
    ...folders.map((folder) => folder.folderPath)
  ]
  return !paths.some((path) => {
    const share = readWslMappedDriveShare(path)
    const own = wslUncPathSubject(path)?.distro ?? wslBridgeOfflineMappedDistro(path, share)
    const letter = wslMappedDriveLetterOf(path)
    // Another letter without a stored answer may map into the distro.
    return own ? isIt(own) : letter !== null && letter !== 'C' && !share
  })
}
