/**
 * Projects the host's commit would refuse (orcad_migration_repository_path_conflict): their folder
 * is already a different project on the host, or another project of this move has it first. They
 * stay on this computer and are listed, so one duplicate never blocks the rest of the distro.
 */
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'

type PathRow = { readonly id: string; readonly path: string }

/** Ids of `moving` repos to leave out; the host's rows and earlier `moving` rows keep a folder. */
export function wslMoveHostPathConflicts(
  moving: readonly PathRow[],
  /** The host's own repositories, as it lists them (Linux paths). */
  hostRepos: readonly PathRow[],
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): Set<string> {
  const owners = new Map<string, string>()
  for (const repo of hostRepos) {
    owners.set(normalizeRuntimePathForComparison(repo.path), repo.id)
  }
  const conflicts = new Set<string>()
  for (const repo of moving) {
    // The host compares the path the move rewrites the row to.
    const linux = wslMoveSourcePathToLinux(repo.path, distro, mappedDrives)
    if (linux === null) {
      continue
    }
    const key = normalizeRuntimePathForComparison(linux)
    const owner = owners.get(key)
    if (owner !== undefined && owner !== repo.id) {
      conflicts.add(repo.id)
    } else {
      owners.set(key, repo.id)
    }
  }
  return conflicts
}
