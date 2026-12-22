import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  readCheckedOutBranchRef,
  readWorktreeHeadOid
} from '../../git/worktrees/catalog/worktree-list-reader'
import {
  WORKTREE_LIST_TIMEOUT_MS,
  type GitWorktreeExecOptions
} from '../../git/worktrees/worktree-operation-options'
import type { AcceptedCheckoutGuard } from './worktree-removal-gitdir-identity'

export class CleanupHeadMismatch extends CheckoutIdentityRefusal {}

export function guardCleanupHead(
  guard: AcceptedCheckoutGuard,
  worktree: GitWorktreeInfo,
  expected: Pick<GitWorktreeInfo, 'branch' | 'head'> | undefined,
  options: GitWorktreeExecOptions
): AcceptedCheckoutGuard {
  if (!expected) {
    return guard
  }
  const verifyHead = (branch: string | undefined, head: string) => {
    if (branch !== expected.branch || !head || head !== expected.head) {
      throw new CleanupHeadMismatch('The workspace branch or commit changed before cleanup.')
    }
  }
  // Background removal records this listing for restart and branch cleanup.
  verifyHead(worktree.branch, worktree.head)
  const bounded = { ...options, timeout: options.timeout ?? WORKTREE_LIST_TIMEOUT_MS }
  return {
    ...guard,
    verify: async () => {
      await guard.verify()
      const [branch, head] = await Promise.all([
        readCheckedOutBranchRef(worktree.path, bounded),
        readWorktreeHeadOid(worktree.path, bounded)
      ])
      verifyHead(branch, head)
      await guard.verify()
    }
  }
}
