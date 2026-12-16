import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useStore } from 'zustand'
import {
  gridCellHost,
  gridViewHydrationStore,
  pruneGridView
} from '@/lib/workspace/grid-view/grid-view-core-store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { gridCellExecutionHost } from '@/store/slices/worktrees/session/worktree-slice-lookups'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'

/**
 * A cell's workspace as the catalog knows it. A cell that recorded its host is live only on that
 * host (a twin left on another host does not keep it); one without a host takes any unique copy,
 * else the copy on its project's host (folder copies on two hosts only resolve with a host).
 */
export function findGridCellWorkspace<T>(
  lookup: (workspaceId: string, executionHostId?: ExecutionHostId) => T | undefined,
  workspaceId: string,
  recordedHost: ExecutionHostId | undefined,
  fallbackHost: ExecutionHostId
): T | undefined {
  if (recordedHost) {
    return lookup(workspaceId, recordedHost)
  }
  return lookup(workspaceId) ?? lookup(workspaceId, fallbackHost)
}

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
  const catalogAuthoritative = useAppStoreKey('hasHydratedWorktreePurge')
  // The saved grid loads over IPC; cleaning before it lands would check an empty grid and never rerun.
  const gridLoaded = useStore(gridViewHydrationStore, (state) => state.hydrated)
  useEffect(() => {
    if (!catalogAuthoritative || !gridLoaded || reconciledAfterHydration) {
      return
    }
    reconciledAfterHydration = true
    const isOwnWorkspace = (workspaceId: string): boolean => {
      const state = useAppStore.getState()
      const workspace = findGridCellWorkspace(
        state.getKnownWorktreeById,
        workspaceId,
        gridCellHost(workspaceId),
        gridCellExecutionHost(state, workspaceId)
      )
      return workspace !== undefined && !isWorktreeRetiredByRemoval(workspace)
    }
    pruneGridView(isOwnWorkspace)
  }, [catalogAuthoritative, gridLoaded])
}
