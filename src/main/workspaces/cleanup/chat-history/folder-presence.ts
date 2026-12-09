import { lstat } from 'node:fs/promises'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'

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
