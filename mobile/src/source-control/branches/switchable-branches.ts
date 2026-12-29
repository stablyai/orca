import type { RuntimeGitLocalBranches } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'

/** Git refuses a branch that another worktree has checked out, so the picker leaves it out. */
export function switchableBranches(
  local: RuntimeGitLocalBranches,
  statusBranch: string | null | undefined
): string[] {
  const { branches, current, worktreePaths = {} } = local
  // Older hosts send a null `current` for reftable repositories; status still names the branch.
  const own = current ?? statusBranch?.replace(/^refs\/heads\//, '')
  return branches.filter((name) => name === own || !Object.hasOwn(worktreePaths, name))
}
