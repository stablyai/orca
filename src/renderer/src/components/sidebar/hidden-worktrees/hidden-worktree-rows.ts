import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { indexHiddenProjects } from '../../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { isWorktreeHidden } from '../../../../../shared/worktree/visibility/hidden-worktrees'

const anyHiddenByList = new WeakMap<readonly Worktree[], boolean>()

/** Cheap gate for the section: one scan per worktree list, however often the store writes. */
export function hasHiddenWorktrees(worktrees: readonly Worktree[]): boolean {
  let cached = anyHiddenByList.get(worktrees)
  if (cached === undefined) {
    cached = worktrees.some((worktree) => !worktree.isArchived && isWorktreeHidden(worktree))
    anyHiddenByList.set(worktrees, cached)
  }
  return cached
}

/**
 * Hidden workspaces to offer Show for, newest hide first. One inside a hidden project is left to
 * Hidden projects: showing it alone would still not list it. Only this computer's rows are hidden
 * here (canHideWorktreeHere), and an unstamped one is local.
 */
export function selectHiddenWorktrees(
  worktrees: readonly Worktree[],
  repos: readonly Repo[]
): Worktree[] {
  const hiddenProjects = indexHiddenProjects(repos, LOCAL_EXECUTION_HOST_ID)
  return worktrees
    .filter(
      (worktree) =>
        !worktree.isArchived && isWorktreeHidden(worktree) && !hiddenProjects.isRowHidden(worktree)
    )
    .sort((a, b) => (b.hiddenAt ?? 0) - (a.hiddenAt ?? 0) || a.path.localeCompare(b.path))
}
