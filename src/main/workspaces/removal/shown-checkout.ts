import { CheckoutIdentityRefusal } from '#shared/worktree/removal/removal'
import { verifyShownCheckout } from '../../git/worktrees/catalog/checkout-id'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'

/** Refuses when a mark from this host is superseded or its remembered record no longer matches; unknown or unreadable deletes as released. */
export async function assertShownCheckout(
  repoPath: string,
  worktreePath: string,
  shown: string | null | undefined,
  options: GitWorktreeExecOptions,
  refreshList: () => void
): Promise<void> {
  if (!shown || (await verifyShownCheckout(repoPath, worktreePath, shown, options))) {
    return
  }
  // The next delete must carry the renewed mark, even if the list came from a cache.
  bumpWorktreeScanGeneration(repoPath)
  refreshList()
  throw new CheckoutIdentityRefusal(
    `Orca could not confirm that ${worktreePath} is still the workspace you chose; it may have been replaced. Orca left it in place. Check it, then delete it again.`
  )
}
