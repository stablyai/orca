import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { hasErrorCode } from '#shared/errors/errno-code'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

/** Git also says "not a git repository" when it may not read one; null when that isn't the reason. */
export async function gitRepoAccessDenied(path: string): Promise<HostCopyError | null> {
  // describeWslUncAccessDenied decides for these.
  if (isWslUncPath(path)) {
    return null
  }
  const dotGit = join(path, '.git')
  let blocked = path
  try {
    const marker = await stat(dotGit)
    blocked = dotGit
    // Where a .git file points may be another machine's path, so a refusal there proves nothing.
    await (marker.isFile() ? readFile(dotGit) : stat(join(dotGit, 'HEAD')))
    return null
  } catch (error) {
    return hasErrorCode(error, 'EACCES') || hasErrorCode(error, 'EPERM')
      ? new HostCopyError('folderInaccessible', { path: blocked })
      : null
  }
}
