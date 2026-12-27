import type { Worktree } from '#shared/worktree/types'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'

/** A folder or floating workspace in the shape worktree readers expect: it has no lineage of its own. */
export function workspaceAsWorktreeRow(workspace: Worktree): ResolvedWorktree {
  return {
    ...workspace,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: {
      path: workspace.path,
      head: workspace.head,
      branch: workspace.branch,
      isBare: workspace.isBare,
      isMainWorktree: workspace.isMainWorktree
    }
  }
}
