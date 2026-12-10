/**
 * The bridge's end state in the window: a local `\\wsl.localhost` project that was never moved is
 * offline, and offers the one next step that can bring it back, or Remove. Pure, from state the
 * window already holds; deciding it never touches the distro (E9).
 */
import type { AppState } from '@/store/types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { wslHostMovableDistroOfPath } from '../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { WslMoveRowRef } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslBridgeDistroRegistry } from './wsl-bridge-removal-notice-eligibility'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

/** The distro of a local bridge repo while the bridge is offline; null otherwise (gate off: always). */
export function selectWslBridgeOfflineRepoDistro(
  state: Pick<AppState, 'wslBridgeOffline'>,
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
): string | null {
  if (!state.wslBridgeOffline || repo.connectionId) {
    return null
  }
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  return wslHostMovableDistroOfPath(repo.path)
}

/** The distro of a local folder-backed project group under the bridge while it is offline. */
export function selectWslBridgeOfflineFolderGroupDistro(
  state: Pick<AppState, 'wslBridgeOffline'>,
  group: Pick<ProjectGroup, 'parentPath' | 'connectionId' | 'executionHostId'>
): string | null {
  if (!state.wslBridgeOffline || group.connectionId || !group.parentPath) {
    return null
  }
  if (getRepoExecutionHostId(group) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  return wslHostMovableDistroOfPath(group.parentPath)
}

/** The group's folder workspaces in that distro, read when the user picks Move. */
export function wslBridgeOfflineFolderGroupRows(
  state: Pick<AppState, 'folderWorkspaces'>,
  group: Pick<ProjectGroup, 'id'>,
  distro: string
): WslMoveRowRef[] {
  const key = wslMoveOrchestratorDistroKey(distro)
  return selectFolderWorkspaces(state)
    .filter((workspace) => workspace.projectGroupId === group.id)
    .filter((workspace) => {
      const own = wslHostMovableDistroOfPath(workspace.folderPath)
      return own !== null && wslMoveOrchestratorDistroKey(own) === key
    })
    .map((workspace) => ({ kind: 'folder', id: workspace.id }))
}

/**
 * `convert`: WSL 1 can't run a host, so the conversion command comes first, then Move.
 * `turn-on`: the WSL hosts switch is off (decision 4), so turning it on comes before Move.
 * `move`: the existing move to the distro's host. `none`: moves are paused (serve-only or a
 * block), so only Remove is offered.
 */
export type WslBridgeOfflineNextStep = 'convert' | 'turn-on' | 'move' | 'none'

export function wslBridgeOfflineNextStep(args: {
  distro: string
  registry: WslBridgeDistroRegistry
  settingOn: boolean
  acceptsNewWork: boolean
}): WslBridgeOfflineNextStep {
  if (args.registry?.wsl1.has(wslMoveOrchestratorDistroKey(args.distro))) {
    return 'convert'
  }
  if (!args.settingOn) {
    return 'turn-on'
  }
  return args.acceptsNewWork ? 'move' : 'none'
}
