import { useEffect, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Fetches every worktree again when the number of repos changes. */
export function useWorktreeRefreshOnRepoCountChange(): void {
  const { fetchAllWorktrees } = appStoreActions
  const repoCount = useAppStoreKey('repos', (repos) => repos.length)
  const startupWorktreeRefreshCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  const previousRepoCountRef = useRef(repoCount)
  useEffect(() => {
    const repoCountChanged = previousRepoCountRef.current !== repoCount
    previousRepoCountRef.current = repoCount
    // Why: App owns the initial all-host scan; partial startup catalogs must not trigger broad scans or stale-state purges.
    if (startupWorktreeRefreshCompleted && repoCountChanged && repoCount > 0) {
      void fetchAllWorktrees()
    }
  }, [repoCount, startupWorktreeRefreshCompleted, fetchAllWorktrees])
}
