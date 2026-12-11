import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import { gitRepoRootFor } from './runtime-git-repo-path'

/**
 * The repository root one write addresses. `gitRepoRootFor` resolves both sides on disk, so a
 * symlink inside the workspace can never point a stage, discard or commit outside it; this named
 * entry keeps the write paths on that one rule.
 * @param worktreePath the resolved worktree root
 * @param repoPath root-relative repository path; absent or empty is the worktree itself
 * @returns the resolved repository root the write runs in
 * @throws `invalid_repo_path` when the path exists but resolves outside the worktree
 */
export async function writeRepoRootFor(
  worktreePath: string,
  repoPath: string | undefined,
  options: { wslDistro?: string } = {}
): Promise<string> {
  const root = await gitRepoRootFor(worktreePath, repoPath, options)
  if (repoPath === undefined || repoPath === '') {
    return root
  }
  const [realWorktree, realRoot] = await Promise.all([realpath(worktreePath), realpath(root)])
  // One trailing separator, so a filesystem root (`/` or `D:\`) still prefixes its own children.
  const worktreePrefix = realWorktree.endsWith(sep) ? realWorktree : `${realWorktree}${sep}`
  if (realRoot !== realWorktree && !realRoot.startsWith(worktreePrefix)) {
    throw new Error('invalid_repo_path')
  }
  return root
}
