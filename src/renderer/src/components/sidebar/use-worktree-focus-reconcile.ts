import { useEffect } from 'react'

const WORKTREE_FOCUS_RECONCILE_INTERVAL_MS = 60_000

/**
 * Watcher deltas can be dropped (FSEvents overflow, relays), so worktrees added or removed
 * outside Orca stay stale until something rescans; regaining window focus reconciles (#17746).
 */
export function useWorktreeFocusReconcile(
  enabled: boolean,
  fetchAllWorktrees: () => Promise<unknown>
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    let lastRefreshAt = Date.now()
    let inFlight = false
    const onFocus = (): void => {
      if (inFlight || Date.now() - lastRefreshAt < WORKTREE_FOCUS_RECONCILE_INTERVAL_MS) {
        return
      }
      inFlight = true
      lastRefreshAt = Date.now()
      void fetchAllWorktrees().finally(() => {
        inFlight = false
      })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [enabled, fetchAllWorktrees])
}
