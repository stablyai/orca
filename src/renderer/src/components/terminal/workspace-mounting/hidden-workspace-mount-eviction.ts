import { useAppStore } from '../../../store/index'
import { getClientHostedBrowserRows } from '../../../runtime/browser/client-hosting/client-hosted-browser-row-state'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { layoutHoldsOnlyOverlayViews } from '../workbench/released-layout-eligibility'
import { hasPendingBackgroundMounts } from './activation-deferred-tab-admission'

// Why: each mounted hidden workspace keeps its surface, overlay layers and store subscriptions, so memory grew with every workspace visited.
export const MAX_HIDDEN_MOUNTED_WORKSPACES = 10

export type HiddenWorkspaceMountEvictionInputs = {
  mountedWorktreeIds: Set<string>
  /** Most recently shown first; the caller's ref, trimmed here to mounted workspaces. */
  shownOrder: string[]
  renderedActiveWorktreeId: string | null
  parkedWorktreeIds: ReadonlySet<string>
  forceParkedWorktreeIds: ReadonlySet<string>
  measurableBackgroundWorktreeIds: ReadonlySet<string>
  prewarmLeases: ReadonlyMap<string, unknown>
  backgroundMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
  activationDeferredMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
  startupHeldWorktreeId: string | null
  activityTerminalPortals: readonly { worktreeId: string }[]
}

/** Only a released surface may go; what stays must keep a mounted owner: live guests, simulators, rooms, uncovered terminals. */
function holdsMountedOnlyState(worktreeId: string): boolean {
  const state = useAppStore.getState()
  if ((state.browserTabsByWorktree[worktreeId]?.length ?? 0) > 0) {
    return true
  }
  if (getClientHostedBrowserRows(worktreeId).length > 0) {
    return true
  }
  // Editors, diffs and landing pickers keep view state in the mounted layout.
  if (
    (state.unifiedTabsByWorktree[worktreeId]?.length ?? 0) === 0 ||
    !layoutHoldsOnlyOverlayViews(worktreeId, state.groupsByWorktree[worktreeId] ?? [])
  ) {
    return true
  }
  if (
    state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) => tab.contentType === 'simulator' || tab.contentType === 'room'
    )
  ) {
    return true
  }
  // Unmounted workspaces get controller-level parked watchers, so only tabs they cover may leave.
  return (state.tabsByWorktree[worktreeId] ?? []).some(
    (tab) => !canWatcherCoverParkedTerminalTab(worktreeId, tab)
  )
}

/** Unmount parked hidden workspaces beyond the most recent few; the next visit remounts them like a first visit. */
export function evictHiddenMountedWorkspaces(inputs: HiddenWorkspaceMountEvictionInputs): void {
  const {
    mountedWorktreeIds,
    shownOrder,
    renderedActiveWorktreeId,
    backgroundMountTabIdsByWorktree,
    activationDeferredMountTabIdsByWorktree
  } = inputs
  if (renderedActiveWorktreeId) {
    const index = shownOrder.indexOf(renderedActiveWorktreeId)
    if (index !== 0) {
      if (index > 0) {
        shownOrder.splice(index, 1)
      }
      shownOrder.unshift(renderedActiveWorktreeId)
    }
  }
  for (let index = shownOrder.length - 1; index >= 0; index--) {
    if (!mountedWorktreeIds.has(shownOrder[index]!)) {
      shownOrder.splice(index, 1)
    }
  }
  const ranked = new Set(shownOrder)
  // Mounted but never shown (background mounts, startup restores) rank oldest.
  const hidden = [...shownOrder, ...[...mountedWorktreeIds].filter((id) => !ranked.has(id))].filter(
    (id) => id !== renderedActiveWorktreeId
  )
  for (const worktreeId of hidden.slice(MAX_HIDDEN_MOUNTED_WORKSPACES)) {
    if (
      !inputs.parkedWorktreeIds.has(worktreeId) ||
      inputs.forceParkedWorktreeIds.has(worktreeId) ||
      inputs.measurableBackgroundWorktreeIds.has(worktreeId) ||
      inputs.prewarmLeases.has(worktreeId) ||
      inputs.startupHeldWorktreeId === worktreeId ||
      inputs.activityTerminalPortals.some((portal) => portal.worktreeId === worktreeId) ||
      hasPendingBackgroundMounts(backgroundMountTabIdsByWorktree.get(worktreeId) ?? null) ||
      holdsMountedOnlyState(worktreeId)
    ) {
      continue
    }
    mountedWorktreeIds.delete(worktreeId)
    backgroundMountTabIdsByWorktree.delete(worktreeId)
    activationDeferredMountTabIdsByWorktree.delete(worktreeId)
  }
}
