/**
 * New local projects while the WSL bridge is offline: a folder inside a distro is refused (its
 * host takes it), and a Windows drive folder picked through a distro is saved at its drive path.
 * With the bridge online every path passes unchanged.
 */
import { stat } from 'node:fs/promises'
import { basename, dirname, join, win32 } from 'node:path'
import { parseWslUncPath, wslUncDrivePathToWindows } from '../../../shared/file-access/wsl-paths'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { WslProjectNeedsHostError } from '../../../shared/remote-runtime/wsl-hosts/wsl-project-needs-host-refusal'
import { resolveCreatePathAlias } from '../../workspaces/creation/worktree-create-in-flight'
import { bridgeDistroOf, wslBridgeRefusesNewProjects } from './wsl-bridge-offline'

export type ProjectFolderAdmission = {
  /** The folder to add, clone into or create in; its drive path when it was picked through a distro. */
  folder: string
  /** The offline project already saved there: hand it back without reading its folder. */
  saved?: Repo
  /** `path` as `folder` is spelled now. */
  respell: (path: string) => string
  /** A project saved through a distro at this drive path; only for a folder picked that way. */
  savedThroughWsl: (windowsPath: string) => Repo | undefined
}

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

function findSavedProject(store: ProjectCatalog, path: string): Repo | undefined {
  const key = folderKey(path)
  return store.getRepos().find((repo) => !isOnSsh(repo) && folderKey(repo.path) === key)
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

/**
 * Asked before an add, clone or create writes anything; `childName` is the folder a clone or
 * create makes. Throws the refusal.
 */
export async function admitProjectFolder(
  store: ProjectCatalog,
  folder: string,
  childName?: string
): Promise<ProjectFolderAdmission> {
  const unchanged = { folder, respell: (path: string) => path, savedThroughWsl: () => undefined }
  if (!wslBridgeRefusesNewProjects()) {
    return unchanged
  }
  // A mapped drive or a junction can lead into a distro too.
  const sharePath = parseWslUncPath(folder)
    ? win32.normalize(folder)
    : await resolveCreatePathAlias(folder)
  const bridge = bridgeDistroOf(sharePath) ?? bridgeDistroOf(folder)
  if (!bridge) {
    return unchanged
  }
  const target = (base: string): string => (childName ? win32.join(base, childName) : base)
  const saved =
    findSavedProject(store, target(folder)) ?? findSavedProject(store, target(bridge.sharePath))
  const drivePath = drivePathOf(bridge.sharePath)
  if (saved) {
    return {
      ...unchanged,
      folder: childName ? win32.dirname(saved.path) : saved.path,
      ...(bridgeDistroOf(saved.path) ? { saved } : {})
    }
  }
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
    savedThroughWsl: (windowsPath) => findSavedProject(store, windowsPath)
  }
}

/** Where a clone goes, asked before it writes anything. */
export async function admitClonePath(store: ProjectCatalog, clonePath: string): Promise<string> {
  const name = basename(clonePath)
  const destination = dirname(clonePath)
  const { folder } = await admitProjectFolder(store, destination, name)
  return folder === destination ? clonePath : join(folder, name)
}

/** A parent folder and the repositories picked in it; an SSH import passes as it came. */
export async function admitNestedImport<
  T extends { parentPath: string; projectPaths: string[]; connectionId?: string }
>(
  store: ProjectCatalog,
  args: T
): Promise<{ args: T } & Pick<ProjectFolderAdmission, 'savedThroughWsl'>> {
  if (args.connectionId) {
    return { args, savedThroughWsl: () => undefined }
  }
  const { folder, respell, savedThroughWsl } = await admitProjectFolder(store, args.parentPath)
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
