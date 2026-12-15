import { useEffect, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { appStoreActions } from '@/store/actions'
import type { FileExplorerInstance } from '../tree/file-explorer-types'

/** Clears the search query once per reveal so the tree can show it; a later query cancels that reveal. */
export function useClearNameFilterForReveal({
  target = 'sidebar',
  activeWorktreeId,
  hasQuery,
  clearQuery,
  retireLatch
}: {
  /** Only the targeted instance clears its query; the other pane keeps its search. */
  target?: FileExplorerInstance
  activeWorktreeId: string | null
  hasQuery: boolean
  clearQuery: () => void
  /** Revealing leaves search, so an empty field drops the text intent an earlier Find set. */
  retireLatch?: () => void
}): void {
  const pendingReveal = useAppStoreKey('pendingExplorerReveal')
  const clearPendingExplorerReveal = appStoreActions.clearPendingExplorerReveal
  const handledRevealRef = useRef<AppState['pendingExplorerReveal']>(null)
  useEffect(() => {
    if (
      !pendingReveal ||
      pendingReveal.worktreeId !== activeWorktreeId ||
      (pendingReveal.target ?? 'sidebar') !== target
    ) {
      return
    }
    if (handledRevealRef.current === pendingReveal) {
      // Why: a query typed after the clear replaces the reveal so it cannot resolve under hidden rows or stay stuck.
      if (hasQuery) {
        clearPendingExplorerReveal()
      }
      return
    }
    handledRevealRef.current = pendingReveal
    if (hasQuery) {
      clearQuery()
    } else {
      retireLatch?.()
    }
  }, [
    pendingReveal,
    target,
    activeWorktreeId,
    hasQuery,
    clearQuery,
    retireLatch,
    clearPendingExplorerReveal
  ])
}
