/**
 * The bridge's end state in the window: a local `\\wsl.localhost` (or mapped-drive) project that was
 * never moved is offline, and offers the one next step that can bring it back, or Remove. A Windows
 * drive seen through WSL (`\\wsl.localhost\<d>\mnt\<x>`) offers its drive path instead. Pure, from
 * state the window already holds; deciding it never touches the distro.
 */
import type { AppState } from '@/store/types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  wslHostMovableDistroOfPath,
  wslUncDrivePathToWindows,
  wslUncPathSubject
} from '../../../../shared/file-access/wsl-paths'
import { isUserWslDistro } from '#shared/wsl-move/wsl-bridge-distro-registration'
import { wslMappedDrivePathToShare } from '../../../../shared/wsl-move/wsl-mapped-drive-share-path'
import { wslMappedDriveLetterOf } from './wsl-mapped-drive-share-store'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { WslMoveRowRef } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslBridgeDistroRegistry } from './wsl-bridge-removal-notice-eligibility'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'

/** A project row that may sit under the bridge: a repo, or a folder-backed project group. */
export type WslBridgeOfflineOwner = {
  path: string | null
  kind?: Repo['kind']
  connectionId?: string | null
  executionHostId?: string | null
}

/** The local path of a project while the bridge is offline; null otherwise (gate off: always). */
export function selectWslBridgeOfflineLocalPath(
  state: Pick<AppState, 'wslBridgeOffline'>,
  owner: WslBridgeOfflineOwner
): string | null {
  if (!state.wslBridgeOffline || owner.connectionId || !owner.path) {
    return null
  }
  return getRepoExecutionHostId(owner) === LOCAL_EXECUTION_HOST_ID ? owner.path : null
}

/**
 * The row a repo header's offline state reads: ids repeat across hosts, so a header not placed on
 * another host reads this computer's same-id row; a twin never hides it.
 */
export function selectWslBridgeOfflineHeaderRepo(
  repos: AppState['repos'],
  repo: Repo,
  headerHostId: string | undefined
): Repo {
  if (headerHostId !== undefined && headerHostId !== LOCAL_EXECUTION_HOST_ID) {
    return repo
  }
  return (
    getIndexedReposById(repos, repo.id).find(
      (row) => getRepoExecutionHostId(row) === LOCAL_EXECUTION_HOST_ID
    ) ?? repo
  )
}

/** A local `\\wsl.localhost` project's distro (a Windows drive seen through WSL too) while offline. */
export function selectWslBridgeOfflineRepoDistro(
  state: Pick<AppState, 'wslBridgeOffline'>,
  owner: WslBridgeOfflineOwner
): string | null {
  const path = selectWslBridgeOfflineLocalPath(state, owner)
  return path ? (wslUncPathSubject(path)?.distro ?? null) : null
}

/**
 * The distro a local workspace sits inside while the bridge is offline, when its project's own
 * folder isn't in WSL (a Windows-drive git project on a WSL runtime): the header shows nothing, so
 * the row says it. A pure path check against the shares drive letters last mapped to, as main's
 * offline cover is; a folder project's Task Folder stays online there, so it says nothing.
 */
export function selectWslBridgeOfflineWorkspaceDistro(
  state: Pick<AppState, 'wslBridgeOffline'>,
  owner: WslBridgeOfflineOwner,
  workspacePath: string,
  shares: { owner: string | null; workspace: string | null }
): string | null {
  const projectPath = selectWslBridgeOfflineLocalPath(state, owner)
  if (
    !projectPath ||
    (owner.kind && isFolderRepo({ kind: owner.kind })) ||
    wslUncPathSubject(projectPath) ||
    wslBridgeOfflineMappedDistro(projectPath, shares.owner)
  ) {
    return null
  }
  const own = wslUncPathSubject(workspacePath)
  if (own) {
    return own.drive ? null : own.distro
  }
  return wslBridgeOfflineMappedDistro(workspacePath, shares.workspace)
}

/** The Windows path an offline `\\wsl.localhost\<d>\mnt\<x>` project opens at; null otherwise. */
export function wslBridgeOfflineDrivePath(path: string | null): string | null {
  const subject = path ? wslUncPathSubject(path) : null
  return path && subject?.drive ? wslUncDrivePathToWindows(path, subject.distro) : null
}

/**
 * The distro a drive-letter path reaches through the share its letter maps to, as main last
 * answered; null for an unmapped letter or a share outside WSL. Main decides offline the same way.
 */
export function wslBridgeOfflineMappedDistro(
  path: string | null,
  share: string | null
): string | null {
  const letter = path ? wslMappedDriveLetterOf(path) : null
  if (!path || !letter || !share) {
    return null
  }
  const unc = wslMappedDrivePathToShare(path, { letter, share })
  return unc ? wslHostMovableDistroOfPath(unc) : null
}

/**
 * Every local repo of the projects holding `repoIds`: main refuses converting part of a project;
 * another host's repo never follows this computer's runtime, so it is left out.
 */
export function wslBridgeOfflineProjectRepoIds(
  state: Pick<AppState, 'projects' | 'repos'>,
  repoIds: readonly string[]
): string[] {
  const ids = new Set(repoIds)
  for (const project of state.projects) {
    if (project.sourceRepoIds.some((id) => ids.has(id))) {
      project.sourceRepoIds.forEach((id) => ids.add(id))
    }
  }
  // A same-id twin on another host never hides this computer's row.
  const local = new Set(
    state.repos
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map((repo) => repo.id)
  )
  const known = new Set(state.repos.map((repo) => repo.id))
  return [...ids].filter((id) => local.has(id) || !known.has(id))
}

/** A group's rows on a Windows drive seen through `distro`, read when the user picks the drive path. */
export function wslBridgeOfflineFolderGroupDriveRows(
  state: Pick<AppState, 'folderWorkspaces' | 'repos' | 'projects'>,
  group: Pick<ProjectGroup, 'id'>,
  distro: string
): { repoIds: string[]; folderWorkspaceIds: string[] } {
  const key = wslMoveOrchestratorDistroKey(distro)
  const onDrive = (path: string): boolean => {
    const own = wslUncPathSubject(path)
    return own?.drive === true && wslMoveOrchestratorDistroKey(own.distro) === key
  }
  return {
    repoIds: wslBridgeOfflineProjectRepoIds(
      state,
      state.repos
        .filter((repo) => repo.projectGroupId === group.id && onDrive(repo.path))
        .map((repo) => repo.id)
    ),
    folderWorkspaceIds: selectFolderWorkspaces(state)
      .filter((workspace) => workspace.projectGroupId === group.id)
      .filter((workspace) => onDrive(workspace.folderPath))
      .map((workspace) => workspace.id)
  }
}

/** The group's folder workspaces under the bridge, read when the user picks Move. */
export function wslBridgeOfflineFolderGroupRows(
  state: Pick<AppState, 'folderWorkspaces'>,
  group: Pick<ProjectGroup, 'id' | 'parentPath'>,
  distro: string
): WslMoveRowRef[] {
  const key = wslMoveOrchestratorDistroKey(distro)
  const groupLetter = group.parentPath ? wslMappedDriveLetterOf(group.parentPath) : null
  return selectFolderWorkspaces(state)
    .filter((workspace) => workspace.projectGroupId === group.id)
    .filter((workspace) => {
      const own = wslHostMovableDistroOfPath(workspace.folderPath)
      // A mapped-drive group: its folders on the same letter reach the same share.
      return own !== null
        ? wslMoveOrchestratorDistroKey(own) === key
        : groupLetter !== null && wslMappedDriveLetterOf(workspace.folderPath) === groupLetter
    })
    .map((workspace) => ({ kind: 'folder', id: workspace.id }))
}

/**
 * `convert`: WSL 1 can't run a host, so the conversion command comes first, then Move.
 * `restart`: the WSL hosts switch went off mid-run; offline lasts until relaunch, which lifts it
 * (even on WSL 1, so it comes first).
 * `move`: the existing move to the distro's host; `cannotMove`: it would refuse this project, so
 * its dialog is opened for the reason. `drivePath`: a Windows drive seen through WSL
 * reopens at its drive path, on WSL 1 too; `noDrivePath` when it has none Orca can open.
 * `none`: moves are paused (serve-only or a block), so only Remove is offered.
 * `checking`: the registry's first read hasn't answered whether it is WSL 1.
 * `moving`: a move of the distro runs; a second one would be refused.
 * `notInstalled`: the registry no longer lists the distro, so no host can run in it, nor does a
 * restart open it.
 * `finishRemoval`: its host's Remove didn't finish, and Move is refused until it does.
 */
export type WslBridgeOfflineNextStep =
  | 'convert'
  | 'restart'
  | 'move'
  | 'cannotMove'
  | 'drivePath'
  | 'noDrivePath'
  | 'none'
  | 'checking'
  | 'notInstalled'
  | 'moving'
  | 'finishRemoval'

/** Only on a full answer: not for a distro the list leaves out, nor beside an entry without a name yet. */
export function wslDistroNotInstalled(registry: WslBridgeDistroRegistry, distro: string): boolean {
  return (
    registry !== null &&
    isUserWslDistro(distro) &&
    !registry.registered.has('') &&
    !registry.registered.has(wslMoveOrchestratorDistroKey(distro))
  )
}

export function wslBridgeOfflineNextStep(args: {
  distro: string
  drive: boolean
  registry: WslBridgeDistroRegistry
  settingOn: boolean
  acceptsNewWork: boolean
  cannotMove?: boolean
  registryChecked?: boolean
  moving?: boolean
  removalPending?: boolean
}): WslBridgeOfflineNextStep {
  // A Windows drive seen through WSL opens at its drive path, without the distro.
  const isGone = !args.drive && wslDistroNotInstalled(args.registry, args.distro)
  if (!args.settingOn) {
    return isGone ? 'notInstalled' : 'restart'
  }
  // Main refuses the drive-path conversion under the same pause as moves.
  if (args.drive) {
    return args.acceptsNewWork ? 'drivePath' : 'none'
  }
  if (args.moving) {
    return 'moving'
  }
  if (!args.registry && !args.registryChecked) {
    return 'checking'
  }
  if (isGone) {
    return 'notInstalled'
  }
  if (args.registry?.wsl1.has(wslMoveOrchestratorDistroKey(args.distro))) {
    return 'convert'
  }
  if (!args.acceptsNewWork) {
    return 'none'
  }
  if (args.removalPending) {
    return 'finishRemoval'
  }
  return args.cannotMove ? 'cannotMove' : 'move'
}
