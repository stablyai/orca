import { useAppStore } from '../../../store/index'
import { getClientHostedBrowserRows } from '../../../runtime/browser/client-hosting/client-hosted-browser-row-state'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { hasPendingParkedTerminalNotification } from '../../terminal-pane/parking/output-watchers/parked-pty-watcher-registry'
import { layoutHoldsOnlyOverlayViews } from '../workbench/released-layout-eligibility'
import { hasPendingBackgroundMounts } from './activation-deferred-tab-admission'

// Why: each mounted hidden workspace keeps its surface, overlay layers and store subscriptions, so memory grew with every workspace visited.
export const MAX_HIDDEN_MOUNTED_WORKSPACES = 10

export type HiddenWorkspaceMountEvictionInputs = {
  mountedWorktreeIds: Set<string>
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

type State = ReturnType<typeof useAppStore.getState>
type HeldInputs = readonly unknown[]

function heldInputs(state: State, worktreeId: string): HeldInputs {
  return [
    state.unifiedTabsByWorktree[worktreeId],
    state.groupsByWorktree[worktreeId],
    state.tabsByWorktree[worktreeId],
    state.browserTabsByWorktree[worktreeId]
  ]
}

/** Only a released surface may go; what stays must keep a mounted owner: live guests, simulators, rooms, uncovered terminals. */
function holdsMountedOnlyState(state: State, worktreeId: string): boolean {
  if ((state.browserTabsByWorktree[worktreeId]?.length ?? 0) > 0) {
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

function sameInputs(a: HeldInputs, b: HeldInputs): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

/** Unmounts parked hidden workspaces beyond the most recently shown few; the next visit remounts them like a first visit. */
export class HiddenWorkspaceMountEviction {
  /** Most recently shown first, trimmed to mounted workspaces. */
  private shownOrder: string[] = []
  private lastPass: readonly unknown[] = []
  // Only "must stay" verdicts are cached: a stale one keeps a surface mounted, never unmounts one.
  private heldByWorktree = new Map<string, HeldInputs>()

  apply(inputs: HiddenWorkspaceMountEvictionInputs): void {
    const { mountedWorktreeIds, renderedActiveWorktreeId } = inputs
    const pass = [
      renderedActiveWorktreeId,
      mountedWorktreeIds.size,
      inputs.parkedWorktreeIds,
      inputs.forceParkedWorktreeIds
    ]
    // Why: the controller renders on many unrelated writes; only these change which surfaces may go.
    if (sameInputs(pass, this.lastPass)) {
      return
    }
    this.lastPass = pass
    if (renderedActiveWorktreeId && this.shownOrder[0] !== renderedActiveWorktreeId) {
      this.shownOrder = [
        renderedActiveWorktreeId,
        ...this.shownOrder.filter((id) => id !== renderedActiveWorktreeId)
      ]
    }
    this.shownOrder = this.shownOrder.filter((id) => mountedWorktreeIds.has(id))
    for (const id of this.heldByWorktree.keys()) {
      if (!mountedWorktreeIds.has(id)) {
        this.heldByWorktree.delete(id)
      }
    }
    const ranked = new Set(this.shownOrder)
    // Mounted but never shown (background mounts, startup restores) rank oldest.
    const hidden = [
      ...this.shownOrder,
      ...[...mountedWorktreeIds].filter((id) => !ranked.has(id))
    ].filter((id) => id !== renderedActiveWorktreeId)
    if (hidden.length <= MAX_HIDDEN_MOUNTED_WORKSPACES) {
      return
    }
    const state = useAppStore.getState()
    for (const worktreeId of hidden.slice(MAX_HIDDEN_MOUNTED_WORKSPACES)) {
      if (!this.mayEvict(inputs, state, worktreeId)) {
        continue
      }
      mountedWorktreeIds.delete(worktreeId)
      inputs.backgroundMountTabIdsByWorktree.delete(worktreeId)
      inputs.activationDeferredMountTabIdsByWorktree.delete(worktreeId)
    }
    // Evictions change the size; record it so the next render doesn't rerun an identical pass.
    this.lastPass = [
      renderedActiveWorktreeId,
      mountedWorktreeIds.size,
      inputs.parkedWorktreeIds,
      inputs.forceParkedWorktreeIds
    ]
  }

  private mayEvict(
    inputs: HiddenWorkspaceMountEvictionInputs,
    state: State,
    worktreeId: string
  ): boolean {
    const restriction = inputs.backgroundMountTabIdsByWorktree.get(worktreeId) ?? null
    if (
      !inputs.parkedWorktreeIds.has(worktreeId) ||
      inputs.forceParkedWorktreeIds.has(worktreeId) ||
      inputs.measurableBackgroundWorktreeIds.has(worktreeId) ||
      inputs.prewarmLeases.has(worktreeId) ||
      inputs.startupHeldWorktreeId === worktreeId ||
      inputs.activityTerminalPortals.some((portal) => portal.worktreeId === worktreeId) ||
      // An activation's deferred siblings may never drain; their watchers cover them once unmounted.
      (hasPendingBackgroundMounts(restriction) &&
        !inputs.activationDeferredMountTabIdsByWorktree.has(worktreeId)) ||
      getClientHostedBrowserRows(worktreeId).length > 0 ||
      // Disposing a watcher inside its grace wait would drop that bell or completion.
      hasPendingParkedTerminalNotification(worktreeId)
    ) {
      return false
    }
    const current = heldInputs(state, worktreeId)
    const held = this.heldByWorktree.get(worktreeId)
    if (held && sameInputs(held, current)) {
      return false
    }
    if (holdsMountedOnlyState(state, worktreeId)) {
      this.heldByWorktree.set(worktreeId, current)
      return false
    }
    this.heldByWorktree.delete(worktreeId)
    return true
  }
}
