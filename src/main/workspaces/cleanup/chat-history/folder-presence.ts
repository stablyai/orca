import { lstat } from 'node:fs/promises'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import {
  isWslBackedPath,
  wslMappedDriveLetterForCheck,
  isWslShare,
  type WslMappedDriveAnswer
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'

export function isSafeCleanupPath(
  path: string,
  answers: readonly WslMappedDriveAnswer[] | undefined
): boolean {
  if (isWslBackedPath(path) || /^[\\/]{2}[?.][\\/]/.test(path)) {
    return false
  }
  if (/^[A-Za-z]:(?![\\/]|$)/.test(path)) {
    return false
  }
  const letter = wslMappedDriveLetterForCheck(path)
  if (!letter) {
    return true
  }
  const answer = answers?.find((a) => a.letter.toUpperCase() === letter.toUpperCase())
  const now = Date.now()
  return (
    !!answer &&
    answer.lookup === 'read' &&
    !isWslShare(answer.share) &&
    answer.at <= now &&
    now - answer.at < 5 * 60_000
  )
}

/** Whether the path exists: a permission or I/O error, or a WSL path (a touch boots its distro), is `unknown`. */
export async function presence(path: string): Promise<'present' | 'missing' | 'unknown'> {
  if (isWslBackedPath(path)) {
    return 'unknown'
  }
  return lstat(path).then(
    () => 'present' as const,
    (error: unknown) => (isPathAbsentError(error) ? 'missing' : 'unknown')
  )
}

export function areSafeCleanupPaths(
  paths: readonly (string | null | undefined)[],
  answers: readonly WslMappedDriveAnswer[] | undefined
): boolean {
  return paths.every(
    (path) => typeof path === 'string' && path.length > 0 && isSafeCleanupPath(path, answers)
  )
}
