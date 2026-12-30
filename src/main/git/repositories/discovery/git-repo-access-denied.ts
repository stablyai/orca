import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { hasErrorCode } from '#shared/errors/errno-code'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

/** Git also says "not a git repository" when it may not open the folder; null when it may.
 *  A closed .git alone gives null too: the folder still opens as a plain one. */
export async function gitRepoAccessDenied(path: string): Promise<HostCopyError | null> {
  try {
    await access(path, constants.X_OK)
    return null
  } catch (error) {
    if (!hasErrorCode(error, 'EACCES') && !hasErrorCode(error, 'EPERM')) {
      return null
    }
    // A plain file without the execute bit is refused too; that is no missing permission.
    const isFolder = await stat(path).then(
      (stats) => stats.isDirectory(),
      () => true
    )
    return isFolder ? new HostCopyError('folderInaccessible', { path }) : null
  }
}
