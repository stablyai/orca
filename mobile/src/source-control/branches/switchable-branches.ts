import type { RuntimeGitLocalBranches } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'

/** `current` is null in reftable repositories; status still names this checkout's own branch. */
export function ownBranch(
  { current }: RuntimeGitLocalBranches,
  statusBranch: string | null | undefined
): string | undefined {
  return current ?? statusBranch?.replace(/^refs\/heads\//, '')
}

/** Git refuses a branch that another worktree has checked out, so the picker leaves it out. */
export function switchableBranches(
  local: RuntimeGitLocalBranches,
  statusBranch: string | null | undefined
): string[] {
  const { branches, worktreePaths = {} } = local
  const own = ownBranch(local, statusBranch)
  return branches.filter((name) => name === own || !Object.hasOwn(worktreePaths, name))
}
