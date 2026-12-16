import { focusActiveCellForRightSidebar } from '@/lib/workspace/grid-view/grid-view-activation'
import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { enterGridViewFocus, gridViewStore } from '@/lib/workspace/grid-view/grid-view-store'
import { inGrid } from '@/lib/workspace/grid-view/grid-view-core-store'

/**
 * Leaving the grid for a workspace outside it by any route (⌘J, ⌘1–9, a notification) shows that one
 * alone with Back to view returning to the cell left, as a sidebar open does.
 */
export function useGridViewReturnTracking(): void {
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const previousRef = useRef(activeWorktreeId)
  useEffect(() => {
    const previous = previousRef.current
    previousRef.current = activeWorktreeId
    const { columns } = gridViewStore.getState()
    if (
      previous !== activeWorktreeId &&
      inGrid(columns, previous) &&
      !inGrid(columns, activeWorktreeId)
    ) {
      enterGridViewFocus(previous)
    }
  }, [activeWorktreeId])
}

/**
 * Every right-sidebar opener (shortcuts, menus, find in files, terminal selection search, bots, plugins,
 * review panels, reveal in explorer) bumps the route request. The grid hides the sidebar, so while the
 * grid shows, the request opens the active cell alone, where the sidebar shows.
 */
export function useRightSidebarRequestsLeaveGrid(): void {
  useEffect(() => {
    let previous = useAppStore.getState().rightSidebarRouteRequestId
    return subscribeAppStoreKeys(['rightSidebarRouteRequestId'], () => {
      const state = useAppStore.getState()
      const changed = state.rightSidebarRouteRequestId !== previous
      previous = state.rightSidebarRouteRequestId
      if (changed && focusActiveCellForRightSidebar()) {
        state.setRightSidebarOpen(true)
      }
    })
  }, [])
}
