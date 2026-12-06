import { isPathInsideOrEqual, rebasePathInsideRoot } from '../../file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'

export function rebaseCwdFromPriorWorkspaceRoot(
  cwd: string,
  root: string,
  priorWorktreeIds: readonly string[] | undefined
): string | null {
  if (isPathInsideOrEqual(root, cwd)) {
    return null
  }
  for (const priorWorktreeId of priorWorktreeIds ?? []) {
    const oldRoot = splitWorktreeIdForFilesystem(priorWorktreeId)?.worktreePath
    const moved = oldRoot ? rebasePathInsideRoot(cwd, oldRoot, root) : null
    if (moved) {
      return moved
    }
  }
  return null
}
