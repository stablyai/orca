import type { BroadcastableWindow } from '../../../host/full-window-broadcast-port'
import type { Store } from '../../../persistence/loading-store/store'
import {
  clearSparseCheckoutStateCache,
  clearSparseCheckoutStateCacheForRepo,
  onSparseCheckoutStateChanged
} from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'

let activeStore: Store | undefined

/** Clear cached sparse-checkout state for one repo when sparse config changes or watcher events are lost. */
export function invalidateSparseCheckoutCacheForRepoId(repoId: string): void {
  const repoPath = activeStore?.getRepo(repoId)?.path
  if (repoPath) {
    clearSparseCheckoutStateCacheForRepo(repoPath)
  } else {
    clearSparseCheckoutStateCache()
  }
}

/** Publish stale-while-revalidate sparse flips as worktree changes and keep store lookup wired for watcher invalidation. */
export function registerSparseCheckoutCacheInvalidation(
  mainWindow: BroadcastableWindow | null,
  store: Store
): () => void {
  activeStore = store
  onSparseCheckoutStateChanged((repoPath) => {
    // A flipped entry may reflect a shared-config edit; clear the repo so siblings reconcile too.
    clearSparseCheckoutStateCacheForRepo(repoPath)
    const repo = store
      .getRepos()
      .find((candidate) => areWorktreePathsEqual(candidate.path, repoPath))
    if (repo) {
      notifyWorktreesChanged(mainWindow, repo.id)
    }
  })
  return () => {
    if (activeStore === store) {
      activeStore = undefined
    }
    onSparseCheckoutStateChanged(undefined)
  }
}
