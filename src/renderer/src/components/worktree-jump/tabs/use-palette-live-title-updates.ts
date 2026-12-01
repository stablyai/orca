import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { liveTabTitleStoreFor } from '@/store/keyed-subscriptions/live-tab-title-store'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { getUnifiedTabLocation } from '@/store/slices/tabs/unified-tab-location-index'

type PaletteLiveTitleState = {
  dirtyWorktrees: ReadonlySet<string> | null
  tabTick: number
  simulatorTick: number
}

const INITIAL_STATE: PaletteLiveTitleState = {
  dirtyWorktrees: null,
  tabTick: 0,
  simulatorTick: 0
}

/**
 * Tracks live-only title/label updates only while Cmd+J is open so open-tab search refreshes only
 * the owning workspace segment without triggering fleet-wide worktree re-sorting.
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
    let pendingSimulator = false
    let flushScheduled = false
    let rafId: number | null = null
    const flush = (): void => {
      flushScheduled = false
      rafId = null
      const worktrees = pendingWorktrees
      const sim = pendingSimulator
      pendingWorktrees = null
      pendingSimulator = false
      if (!worktrees && !sim) {
        return
      }
      setState((prev) => ({
        dirtyWorktrees: worktrees,
        tabTick: worktrees ? prev.tabTick + 1 : prev.tabTick,
        simulatorTick: sim ? prev.simulatorTick + 1 : prev.simulatorTick
      }))
    }
    const unsubscribe = store.subscribeAny((changedTabIds, source) => {
      if (source !== 'live' || !changedTabIds || changedTabIds.size === 0) {
        return
      }
      const { tabsByWorktree, unifiedTabsByWorktree } = useAppStore.getState()
      for (const tabId of changedTabIds) {
        const terminalWorktreeId = getTerminalTabOwnerWorktreeId(tabsByWorktree, tabId)
        if (terminalWorktreeId) {
          pendingWorktrees ??= new Set()
          pendingWorktrees.add(terminalWorktreeId)
          continue
        }
        const unified = getUnifiedTabLocation(unifiedTabsByWorktree, tabId)
        if (!unified) {
          continue
        }
        if (unified.tab.contentType === 'simulator') {
          pendingSimulator = true
        } else {
          pendingWorktrees ??= new Set()
          pendingWorktrees.add(unified.worktreeId)
        }
      }
      if ((pendingWorktrees || pendingSimulator) && !flushScheduled) {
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
