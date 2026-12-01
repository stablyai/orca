import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { liveTabTitleStoreFor } from '@/store/keyed-subscriptions/live-tab-title-store'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'

type PaletteLiveTitleState = {
  dirtyWorktrees: ReadonlySet<string> | null
}

const INITIAL_STATE: PaletteLiveTitleState = {
  dirtyWorktrees: null
}

/**
 * Tracks live-only terminal title updates only while Cmd+J is open so open-tab search refreshes
 * only the owning workspace segment without triggering fleet-wide worktree re-sorting.
 */
export function usePaletteLiveTitleUpdates(enabled: boolean): PaletteLiveTitleState {
  const [state, setState] = useState<PaletteLiveTitleState>(INITIAL_STATE)

  useEffect(() => {
    if (!enabled) {
      setState(INITIAL_STATE)
      return
    }
    const store = liveTabTitleStoreFor(useAppStore)
    let pendingWorktrees: Set<string> | null = null
    let flushScheduled = false
    let rafId: number | null = null
    const flush = (): void => {
      flushScheduled = false
      rafId = null
      const worktrees = pendingWorktrees
      pendingWorktrees = null
      if (!worktrees) {
        return
      }
      setState({ dirtyWorktrees: worktrees })
    }
    const unsubscribe = store.subscribeAny((changedTabIds, source) => {
      if (source !== 'live' || !changedTabIds || changedTabIds.size === 0) {
        return
      }
      const { tabsByWorktree } = useAppStore.getState()
      for (const tabId of changedTabIds) {
        const terminalWorktreeId = getTerminalTabOwnerWorktreeId(tabsByWorktree, tabId)
        if (terminalWorktreeId) {
          if (pendingWorktrees === null) {
            pendingWorktrees = new Set()
          }
          pendingWorktrees.add(terminalWorktreeId)
        }
      }
      if (pendingWorktrees && !flushScheduled) {
        flushScheduled = true
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(flush)
        } else {
          flush()
        }
      }
    })
    return () => {
      unsubscribe()
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
    }
  }, [enabled])

  return enabled ? state : INITIAL_STATE
}
