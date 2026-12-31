import type { RemoveWorktreeResult, WorktreeBranchRecovery } from '#shared/worktree/create-types'

export type BranchRecoveryResult = RemoveWorktreeResult & { branchRecovery: WorktreeBranchRecovery }

export function branchRecoveryWarning({
  branchName,
  head,
  status
}: WorktreeBranchRecovery): string {
  if (status === 'restored') {
    return `Git restored the tip of "${branchName}" after deletion. Its earlier reflog may be gone.`
  }
  if (status === 'missing') {
    return `Local branch "${branchName}" is missing after deletion. Its last known tip was ${head}.`
  }
  return `Orca couldn't confirm the restoration of "${branchName}" at ${head}. Check the branch in Git.`
}

// The original ref was deleted. A cleanup request for it must never apply to a replacement.
export class BranchRecoveryError extends Error {
  readonly result: BranchRecoveryResult

  constructor(message: string, cause: unknown, result: BranchRecoveryResult) {
    super(message, { cause })
    this.result = { ...result, warning: branchRecoveryWarning(result.branchRecovery) }
  }
}
