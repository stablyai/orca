/**
 * New local projects while the WSL bridge is offline: a folder inside a distro is refused (its
 * host takes it), and a Windows drive folder picked through a distro is saved at its drive path.
 * With the bridge online every path passes unchanged.
 */
import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { parseWslUncPath, wslUncDrivePathToWindows } from '#shared/file-access/wsl-paths'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { isSameCloneRemote, normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { wslBridgeOfflineMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { WslProjectNeedsHostError } from '#shared/remote-runtime/wsl-hosts/wsl-project-needs-host-refusal'
import { keepProjectRow } from '../../persistence/tracking-repos/project-add-claims'
import { resolveCreatePathAlias } from '../../workspaces/creation/worktree-create-in-flight'
import {
  getWorktreePathSettings,
  hasRepoWorktreeBasePath
} from '../../workspaces/paths/worktree-logic'
import type { WorktreePathSettings } from '../../workspaces/paths/worktree-path-settings'
import {
  assertWslBridgePathOnline,
  bridgeDistroOf,
  wslBridgeRefusesNewProjects
} from './wsl-bridge-offline'

export type ProjectFolderAdmission = {
  /** The folder to add, clone into or create in; its drive path when it was picked through a distro. */
  folder: string
  /** The offline project already saved there: hand it back without reading its folder. */
  saved?: Repo
  /** `path` as `folder` is spelled now. */
  respell: (path: string) => string
  /** A project saved through a distro at this drive path; only for a folder picked that way. */
  savedThroughWsl: (windowsPath: string, kind?: RepoKind) => Repo | undefined
}

type RepoKind = 'git' | 'folder'

type ProjectCatalog = { getRepos(): readonly Repo[] }

const isOnSsh = (repo: Repo): boolean =>
  parseExecutionHostId(getRepoExecutionHostId(repo))?.kind === 'ssh'

function drivePathOf(path: string): string | null {
  const distro = parseWslUncPath(path)?.distro
  return distro ? wslUncDrivePathToWindows(path, distro) : null
}

/** One key for a folder's drive path and its spelling through any distro. */
function folderKey(path: string): string {
  const sharePath = bridgeDistroOf(path)?.sharePath ?? path
  return normalizeRuntimePathForComparison(drivePathOf(sharePath) ?? sharePath)
}

/** Saved under both spellings, the one that still opens wins. */
function findSavedProject(store: ProjectCatalog, path: string, kind?: RepoKind): Repo | undefined {
  const key = folderKey(path)
  const saved = store
    .getRepos()
    .filter(
      (repo) =>
        (!kind || getRepoKind(repo) === kind) && !isOnSsh(repo) && folderKey(repo.path) === key
    )
  return saved.find((repo) => !bridgeDistroOf(repo.path)) ?? saved[0]
}

function refusalOf(sharePath: string, distro: string, drive: boolean): Error {
  if (!drive) {
    return new WslProjectNeedsHostError(distro, parseWslUncPath(sharePath)?.linuxPath ?? sharePath)
  }
  const windowsPath = drivePathOf(sharePath) ?? 'this folder from its Windows drive'
  return new Error(
    `Orca can't open Windows folders through WSL distro '${distro}' anymore. Add ${windowsPath} instead.`
  )
}

const UNCHANGED = { respell: (path: string) => path, savedThroughWsl: () => undefined }

/** The distro path a picked folder leads to while new projects there are refused; null otherwise. */
async function refusedBridgeOf(
  folder: string
): Promise<NonNullable<ReturnType<typeof bridgeDistroOf>> | null> {
  if (!wslBridgeRefusesNewProjects()) {
    return null
  }
  if (parseWslUncPath(folder)) {
    return bridgeDistroOf(win32.normalize(folder))
  }
  // The known drives first: reading a folder on one could start its distro. A junction needs a read.
  return bridgeDistroOf(folder) ?? bridgeDistroOf(await resolveCreatePathAlias(folder))
}

/** The Windows drive folder behind a new pick; throws the refusal for a folder inside the distro. */
async function admitNewFolder(
  store: ProjectCatalog,
  folder: string,
  bridge: NonNullable<ReturnType<typeof bridgeDistroOf>>
): Promise<ProjectFolderAdmission> {
  const drivePath = drivePathOf(bridge.sharePath)
  const isFolder =
    drivePath !== null &&
    (await stat(drivePath).then(
      (entry) => entry.isDirectory(),
      () => false
    ))
  if (drivePath === null || !isFolder) {
    throw refusalOf(bridge.sharePath, bridge.distro, bridge.drive)
  }
  return {
    folder: drivePath,
    respell: (path) => drivePathOf(path) ?? win32.join(drivePath, win32.relative(folder, path)),
    savedThroughWsl: (windowsPath, kind) => findSavedProject(store, windowsPath, kind)
  }
}

/**
 * Asked before an add, clone or create writes anything; `childName` is the folder a clone or
 * create makes. Throws the refusal.
 */
export async function admitProjectFolder(
  store: ProjectCatalog,
  folder: string,
  childName?: string
): Promise<ProjectFolderAdmission> {
  const bridge = await refusedBridgeOf(folder)
  if (!bridge) {
    return { ...UNCHANGED, folder }
  }
  const target = (base: string): string => (childName ? win32.join(base, childName) : base)
  const saved =
    findSavedProject(store, target(folder)) ?? findSavedProject(store, target(bridge.sharePath))
  if (!saved) {
    return admitNewFolder(store, folder, bridge)
  }
  return {
    ...UNCHANGED,
    folder: childName ? win32.dirname(saved.path) : saved.path,
    ...(bridgeDistroOf(saved.path) ? { saved } : {})
  }
}

/**
 * Where a clone goes, asked before it writes anything. An offline project already saved there is
 * handed back when its recorded origin is `url`; its folder can't be read, so any other is refused.
 */
export async function admitClonePath(
  store: ProjectCatalog & Parameters<typeof keepProjectRow>[0],
  clonePath: string,
  url: string
): Promise<{ clonePath: string; saved?: Repo }> {
  if (!wslBridgeRefusesNewProjects()) {
    return { clonePath }
  }
  const name = win32.basename(clonePath)
  const destination = win32.dirname(clonePath)
  const { folder, saved } = await admitProjectFolder(store, destination, name)
  if (saved) {
    const origin = saved.gitRemoteIdentity
    if (
      origin?.remoteName === 'origin' &&
      (origin.canonicalKey === normalizeGitRemoteUrl(url) ||
        isSameCloneRemote(origin.remoteUrl, url))
    ) {
      return { clonePath, saved: keepProjectRow(store, saved) }
    }
    assertNewProjectNotInOfflineWsl(saved)
  }
  return { clonePath: folder === destination ? clonePath : win32.join(folder, name) }
}

/**
 * A parent folder and the repositories picked in it; an SSH import passes as it came. The parent
 * being saved already admits nothing: the picked repositories would be new.
 */
export async function admitNestedImport<
  T extends { parentPath: string; projectPaths: string[]; connectionId?: string }
>(
  store: ProjectCatalog,
  args: T
): Promise<{ args: T } & Pick<ProjectFolderAdmission, 'savedThroughWsl'>> {
  const bridge = args.connectionId ? null : await refusedBridgeOf(args.parentPath)
  if (!bridge) {
    return { args, savedThroughWsl: UNCHANGED.savedThroughWsl }
  }
  const { folder, respell, savedThroughWsl } = await admitNewFolder(store, args.parentPath, bridge)
  return {
    args: { ...args, parentPath: folder, projectPaths: args.projectPaths.map(respell) },
    savedThroughWsl
  }
}

/** The last check, where every new local project is saved. */
export function assertNewProjectNotInOfflineWsl(repo: Repo): void {
  if (!wslBridgeRefusesNewProjects() || isOnSsh(repo)) {
    return
  }
  const bridge = bridgeDistroOf(repo.path)
  if (bridge) {
    throw refusalOf(bridge.sharePath, bridge.distro, bridge.drive)
  }
}

/** Why no folder workspace can be saved at `path`: inside an offline distro it couldn't open. */
export function offlineWslFolderRefusal(path: string): string | null {
  const bridge = wslBridgeRefusesNewProjects() ? bridgeDistroOf(path) : null
  return bridge && wslBridgeOfflineMessage(bridge.distro, bridge.drive)
}

/** Before a create runs or writes anything: neither the project nor its new worktree may be offline. */
export function assertWorkspaceCreateNotInOfflineWsl(
  repo: Repo,
  settings: WorktreePathSettings
): void {
  assertWslBridgePathOnline(repo.path)
  if (
    !wslBridgeRefusesNewProjects() ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return
  }
  const { workspaceDir } = getWorktreePathSettings(repo, settings)
  const distro = bridgeDistroOf(workspaceDir)?.distro
  if (distro) {
    const setting = hasRepoWorktreeBasePath(repo)
      ? "Worktree location in the project's settings"
      : 'Workspace directory in General settings'
    throw new Error(
      `New worktrees go to ${workspaceDir}, which is inside ${distro} and offline. Change ${setting}.`
    )
  }
}
