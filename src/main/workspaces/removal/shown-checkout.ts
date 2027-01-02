import { CheckoutIdentityRefusal } from '#shared/worktree/removal/removal'
import { readCheckoutId } from '../../git/worktrees/catalog/checkout-id'
import { bumpWorktreeScanGeneration } from '../../git/worktrees/catalog/worktree-scan-cache'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'

/** Refuses only when the id shown and the id now were both read and differ; anything unread proves nothing. */
export async function assertShownCheckout(
  repoPath: string,
  worktreePath: string,
  shown: string | null | undefined,
  options: GitWorktreeExecOptions,
  refreshList: () => void,
  listedId?: string
): Promise<void> {
  const current = shown && (listedId ?? (await readCheckoutId(repoPath, worktreePath, options)))
  if (!current || current === shown) {
    return
  }
  // The next delete must carry the id read now, even if the list came from a cache.
  bumpWorktreeScanGeneration(repoPath)
  refreshList()
  throw new CheckoutIdentityRefusal(
    `Orca could not confirm that ${worktreePath} is still the workspace you chose; it may have been replaced. Orca left it in place. Check it, then delete it again.`
  )
}
