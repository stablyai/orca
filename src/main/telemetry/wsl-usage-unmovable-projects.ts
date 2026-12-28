/** Local projects that need, or may need, the `\\wsl.localhost` bridge and that `bridge_projects` leaves out. */
import { wslUncPathSubject } from '#shared/file-access/wsl-paths'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { splitWorktreeId } from '#shared/worktree/id'
import { isWslMappedDriveLastKnownAbsent } from '../wsl/filesystem/wsl-mapped-drive-last-known'
import { noWslForMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-verification'
import { unmovedLocalRows, type WslUsageStore } from './wsl-usage-projects'
import { asSharePath, isOnUnknownDrive } from './wsl-usage-snapshot'

export type WslUnmovableBridgeProjects = {
  /** On a Windows drive, but opened through a distro (`\\wsl.localhost\<d>\mnt\c`). */
  windowsDrive: number
  /** Outside every distro, with worktrees, or the place for new ones, reached through one. */
  distroWorktrees: number
  /** With a folder of either kind on a drive letter whose target Windows never gave. */
  unknownDrive: number
  /** With one on a letter that had no drive when Orca looked. */
  missingDrive: number
}

const isThroughDistro = (path: string): boolean => wslUncPathSubject(asSharePath(path)) !== null

/** Null when the folder's drive has no known target or is gone; from the saved setting, so nothing is opened. */
export function isFloatingFolderInDistro(
  store: Pick<WslUsageStore, 'getSettings'>
): boolean | null {
  const folder = store.getSettings().floatingTerminalCwd?.trim() ?? ''
  if (isThroughDistro(folder)) {
    return true
  }
  const isUnsure = isOnUnknownDrive(folder) || isWslMappedDriveLastKnownAbsent(folder)
  return isUnsure && !noWslForMappedDrives() ? null : false
}

/** From saved rows alone: a worktree deleted outside Orca counts until its row goes. */
export function countUnmovableBridgeProjects(store: WslUsageStore): WslUnmovableBridgeProjects {
  const worktreePaths = new Map<string, string[]>()
  for (const id of Object.keys(store.getAllWorktreeMeta())) {
    const worktree = splitWorktreeId(id)
    if (worktree) {
      const paths = worktreePaths.get(worktree.repoId) ?? []
      worktreePaths.set(worktree.repoId, [...paths, worktree.worktreePath])
    }
  }
  const sharedLocation = store.getSettings().workspaceDir?.trim()
  const mayHaveMappedDrives = !noWslForMappedDrives()
  const counts = { windowsDrive: 0, distroWorktrees: 0, unknownDrive: 0, missingDrive: 0 }
  for (const { path, repo } of unmovedLocalRows(store)) {
    const share = wslUncPathSubject(asSharePath(path))
    if (share) {
      counts.windowsDrive += share.drive ? 1 : 0
      continue
    }
    // Only Git repos get worktrees; without a location of its own a repo uses the shared one.
    const location =
      repo && !isFolderRepo(repo) ? repo.worktreeBasePath?.trim() || sharedLocation : undefined
    const elsewhere = [
      ...(location ? [location] : []),
      ...((repo && worktreePaths.get(repo.id)) ?? [])
    ]
    counts.distroWorktrees += elsewhere.some(isThroughDistro) ? 1 : 0
    if (mayHaveMappedDrives) {
      const paths = [path, ...elsewhere]
      counts.unknownDrive += paths.some(isOnUnknownDrive) ? 1 : 0
      counts.missingDrive += paths.some(isWslMappedDriveLastKnownAbsent) ? 1 : 0
    }
  }
  return counts
}
