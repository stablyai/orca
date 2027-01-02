import type { Worktree } from '#shared/worktree/types'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'

function nestedWorktreePathTest(parentPath: string): (childPath: string) => boolean {
  // Normalize mixed-slash, case-insensitive Windows paths before excluding nested worktrees.
  const windowsPath = isWindowsAbsolutePathLike(parentPath)
  const comparable = (path: string): string => {
    const slashed = path.replace(/\\/g, '/')
    return windowsPath ? slashed.toLowerCase() : slashed
  }
  const prefix = `${comparable(parentPath.replace(/[\\/]+$/, ''))}/`
  return (childPath) => comparable(childPath).startsWith(prefix)
}

export function getNestedWorktreeExcludePaths(
  worktreeId: string,
  worktreePath: string,
  repoWorktrees: readonly Worktree[]
): string[] {
  const isNested = nestedWorktreePathTest(worktreePath)
  return repoWorktrees
    .filter((worktree) => worktree.id !== worktreeId && isNested(worktree.path))
    .map((worktree) => worktree.path)
    .sort()
}
