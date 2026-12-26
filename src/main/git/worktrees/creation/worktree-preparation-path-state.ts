import { lstat } from 'node:fs/promises'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'

export async function preparationPathAbsent(
  path: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  const hostPath = resolveWorktreeHostPath(path, options)
  if (!hostPath) {
    throw new Error('Cannot resolve the prepared checkout path.')
  }
  return lstat(toHostFilesystemPath(hostPath)).then(
    () => false,
    (error: unknown) => {
      if (getErrorCode(error) === 'ENOENT') {
        return true
      }
      throw error
    }
  )
}
