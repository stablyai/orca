import type { WorktreeMeta } from '#shared/worktree/meta-types'

/** `requested` is for the normal server removal, which still writes this rule itself in managed-worktree-removal.ts. */
export function shouldDeleteWorkspaceBranch(
  meta: Pick<WorktreeMeta, 'preserveBranchOnDelete'> | undefined,
  requested?: boolean
): boolean {
  return requested ?? meta?.preserveBranchOnDelete !== true
}
