import { isAbsolute, join, normalize, sep } from 'node:path'

/**
 * The directory a runtime git command reads: the worktree itself, or a repository inside it.
 *
 * Why a separate helper: every runtime git command resolves a worktree selector to one absolute
 * path. A workspace can hold independent repositories (a nested checkout, a vendored tree) that the
 * selector never names, and a plugin asks for one by a root-relative path (`repoPath`). Joining it
 * here keeps the containment rule in one place instead of at each command.
 *
 * @param worktreePath the resolved worktree root
 * @param repoPath root-relative repository path; absent or empty reads the worktree itself
 * @throws when the path is absolute, climbs out of the worktree, or is otherwise unusable
 */
export function gitRepoRootFor(worktreePath: string, repoPath: string | undefined): string {
  if (repoPath === undefined || repoPath === '') {
    return worktreePath
  }
  if (isAbsolute(repoPath) || repoPath.includes('\\')) {
    throw new Error('invalid_repo_path')
  }
  const root = normalize(worktreePath).replace(new RegExp(`${escapeRegExp(sep)}+$`), '')
  const joined = normalize(join(root, repoPath))
  // Containment, not prefix equality: `/work/app-2` must not pass for `/work/app`.
  if (joined !== root && !joined.startsWith(`${root}${sep}`)) {
    throw new Error('invalid_repo_path')
  }
  return joined
}

/** Escape a literal for a regular-expression source string. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
