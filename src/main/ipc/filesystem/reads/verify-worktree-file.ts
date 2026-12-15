import { worktreeRegularFileExists } from '../../../filesystem/local-file-io/worktree-regular-file-exists'
import { resolveDesktopAuthorizedPath } from '../access/local-file-access-resolution'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

export function verifyWorktreeFile(
  worktree: string,
  file: string,
  store: FilesystemHandlerContext['store']
): Promise<boolean> {
  return worktreeRegularFileExists(worktree, file, (path) =>
    resolveDesktopAuthorizedPath(path, store)
  )
}
