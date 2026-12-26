/** Where a checkpoint's folder leads: a drive letter can name another folder by the time of a rewind. */
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { readWindowsDriveTarget } from '../../wsl/filesystem/windows-drive-connections'
import { wslMappedDriveLetterForCheck } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'

/** `undefined`: no drive letter can redirect the folder. `null`: Windows can't say where it leads. */
export type RewindCheckpointFolderTarget = string | null | undefined

/** Never opens the drive, so it starts no distro, and answers within the lookup's time limit. */
export async function readRewindCheckpointFolderTarget(
  cwd: string
): Promise<RewindCheckpointFolderTarget> {
  const letter = process.platform === 'win32' ? wslMappedDriveLetterForCheck(cwd) : null
  if (!letter) {
    return undefined
  }
  return readWindowsDriveTarget(letter)
}

/** Why files may not be restored, or null: `recorded` is null on checkpoints older than this check. */
export function rewindCheckpointFolderRefusal(
  cwd: string,
  recorded: string | null | undefined,
  current: RewindCheckpointFolderTarget
): 'folder-changed' | 'folder-unverified' | null {
  if (current === undefined) {
    return null
  }
  if (current === null) {
    return 'folder-unverified'
  }
  // Without a record, only a letter that is its own local disk is known not to have moved.
  return comparableTarget(current) === comparableTarget(recorded ?? cwd.slice(0, 2))
    ? null
    : 'folder-changed'
}

/** `path` spelled so it still reaches the checkpoint's folder after the letter of `cwd` moved. */
export function rewindCheckpointPathOffLetter(
  path: string,
  cwd: string,
  target: RewindCheckpointFolderTarget
): string {
  const onSameLetter =
    /^[A-Za-z]:/.test(path) && path.slice(0, 2).toUpperCase() === cwd.slice(0, 2).toUpperCase()
  return target && onSameLetter ? `${target.replace(/[\\/]+$/, '')}${path.slice(2)}` : path
}

function comparableTarget(target: string): string {
  return normalizeRuntimePathForComparison(`${target.replace(/[\\/]+$/, '')}\\`)
}
