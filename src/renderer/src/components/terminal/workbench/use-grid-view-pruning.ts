import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { useStore } from 'zustand'
import {
  gridViewHydrationStore,
  pruneGridView
} from '@/lib/workspace/grid-view/grid-view-core-store'
import { gridCellExecutionHost } from '@/store/slices/worktrees/session/worktree-slice-lookups'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'

// Once per window: later, a cell missing from the catalog may only be on a host that went offline.
let reconciledAfterHydration = false

/**
 * Once the saved grid has loaded and Orca's first complete, authoritative listing has settled (every repo
 * and host answered), cells it does not know (moved, rekeyed by a WSL path change, removed while Orca was
 * closed) leave the view.
 * Offline or slow hosts, an unstarted WSL or a hydrating profile hold that listing back, so their cells
 * stay; after it, only explicit removals (the terminal-state purge) drop cells.
 */
export function useGridViewPruning(): void {
  const catalogAuthoritative = useAppStore((state) => state.hasHydratedWorktreePurge)
  // The saved grid loads over IPC; cleaning before it lands would check an empty grid and never rerun.
  const gridLoaded = useStore(gridViewHydrationStore, (state) => state.hydrated)
  useEffect(() => {
    if (!catalogAuthoritative || !gridLoaded || reconciledAfterHydration) {
      return
    }
    reconciledAfterHydration = true
    const isOwnWorkspace = (workspaceId: string): boolean => {
      const state = useAppStore.getState()
      // A folder workspace with copies on two hosts only resolves with its cell's host.
      const workspace =
        state.getKnownWorktreeById(workspaceId) ??
        state.getKnownWorktreeById(workspaceId, gridCellExecutionHost(state, workspaceId))
      return workspace !== undefined && !isWorktreeRetiredByRemoval(workspace)
    }
    pruneGridView(isOwnWorkspace)
  }, [catalogAuthoritative, gridLoaded])
}
