import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { hasErrorCode } from '#shared/errors/errno-code'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

/** Git also says "not a git repository" when it may not open the folder; null when it may.
 *  A closed .git alone gives null too: the folder still opens as a plain one. */
export async function gitRepoAccessDenied(path: string): Promise<HostCopyError | null> {
  // describeWslUncAccessDenied decides for these.
  if (isWslUncPath(path)) {
    return null
  }
  try {
    await lstat(join(path, '.git'))
    return null
  } catch (error) {
    return hasErrorCode(error, 'EACCES') || hasErrorCode(error, 'EPERM')
      ? new HostCopyError('folderInaccessible', { path })
      : null
  }
}
