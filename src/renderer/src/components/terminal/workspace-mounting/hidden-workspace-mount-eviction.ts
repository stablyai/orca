import { useAppStore } from '../../../store/index'
import { getClientHostedBrowserRows } from '../../../runtime/browser/client-hosting/client-hosted-browser-row-state'
import { isQuickCommandEditorOpen } from '../../tab-bar/quick-commands/quick-command-editor-presence'
import { layoutHoldsOnlyOverlayViews } from '../workbench/released-layout-eligibility'
import { hasPendingBackgroundMounts } from './activation-deferred-tab-admission'

// Why: each mounted hidden workspace keeps its surface, overlay layers and store subscriptions, so memory grew with every workspace visited.
export const MAX_HIDDEN_MOUNTED_WORKSPACES = 10

export type HiddenWorkspaceMountEvictionInputs = {
  mountedWorktreeIds: Set<string>
  renderedActiveWorktreeId: string | null
  parkedWorktreeIds: ReadonlySet<string>
  measurableBackgroundWorktreeIds: ReadonlySet<string>
  prewarmLeases: ReadonlyMap<string, unknown>
  backgroundMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
  activationDeferredMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
  startupHeldWorktreeId: string | null
}

type State = ReturnType<typeof useAppStore.getState>
type HeldInputs = {
  unifiedTabs: unknown
  groups: unknown
  terminalTabs: unknown
  browserTabs: unknown
  quickCommandEditorOpen: boolean
}

function heldInputs(state: State, worktreeId: string): HeldInputs {
  return {
    unifiedTabs: state.unifiedTabsByWorktree[worktreeId],
    groups: state.groupsByWorktree[worktreeId],
    terminalTabs: state.tabsByWorktree[worktreeId],
    browserTabs: state.browserTabsByWorktree[worktreeId],
    quickCommandEditorOpen: isQuickCommandEditorOpen(worktreeId)
  }
}

function heldInputsUnchanged(held: HeldInputs, state: State, worktreeId: string): boolean {
  return (
    held.unifiedTabs === state.unifiedTabsByWorktree[worktreeId] &&
    held.groups === state.groupsByWorktree[worktreeId] &&
    held.terminalTabs === state.tabsByWorktree[worktreeId] &&
    held.browserTabs === state.browserTabsByWorktree[worktreeId] &&
    held.quickCommandEditorOpen === isQuickCommandEditorOpen(worktreeId)
  )
}

/** Only a released surface with nothing else to own may go. */
function holdsMountedOnlyState(state: State, worktreeId: string): boolean {
  // Terminal panes and their parked watchers hold pending output effects and title baselines a remount can't rebuild.
  if ((state.tabsByWorktree[worktreeId]?.length ?? 0) > 0) {
    return true
  }
  if ((state.browserTabsByWorktree[worktreeId]?.length ?? 0) > 0) {
    return true
  }
  // Editors, diffs, landing pickers and open dialogs keep view state in the mounted layout.
  if (
    (state.unifiedTabsByWorktree[worktreeId]?.length ?? 0) === 0 ||
    !layoutHoldsOnlyOverlayViews(worktreeId, state.groupsByWorktree[worktreeId] ?? [])
  ) {
    return true
  }
  return (
    state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) => tab.contentType === 'simulator' || tab.contentType === 'room'
    ) ?? false
  )
}

/** Unmounts parked hidden workspaces beyond the most recently shown few; the next visit remounts them like a first visit. */
export class HiddenWorkspaceMountEviction {
  /** Most recently shown first, trimmed to mounted workspaces. */
  private shownOrder: string[] = []
  // Only "must stay" verdicts are cached, keyed by their inputs: unchanged workspaces cost one identity compare per render.
  private heldByWorktree = new Map<string, HeldInputs>()

  apply(inputs: HiddenWorkspaceMountEvictionInputs): void {
    const { mountedWorktreeIds, renderedActiveWorktreeId } = inputs
    if (renderedActiveWorktreeId && this.shownOrder[0] !== renderedActiveWorktreeId) {
      this.shownOrder = [
        renderedActiveWorktreeId,
        ...this.shownOrder.filter((id) => id !== renderedActiveWorktreeId)
      ]
    }
    if (mountedWorktreeIds.size <= MAX_HIDDEN_MOUNTED_WORKSPACES + 1) {
      return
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
    const state = useAppStore.getState()
    for (const worktreeId of hidden.slice(MAX_HIDDEN_MOUNTED_WORKSPACES)) {
      if (!this.mayEvict(inputs, state, worktreeId)) {
        continue
      }
      mountedWorktreeIds.delete(worktreeId)
      inputs.backgroundMountTabIdsByWorktree.delete(worktreeId)
      inputs.activationDeferredMountTabIdsByWorktree.delete(worktreeId)
    }
  }

  private mayEvict(
    inputs: HiddenWorkspaceMountEvictionInputs,
    state: State,
    worktreeId: string
  ): boolean {
    const held = this.heldByWorktree.get(worktreeId)
    if (held && heldInputsUnchanged(held, state, worktreeId)) {
      return false
    }
    if (
      !inputs.parkedWorktreeIds.has(worktreeId) ||
      inputs.measurableBackgroundWorktreeIds.has(worktreeId) ||
      inputs.prewarmLeases.has(worktreeId) ||
      inputs.startupHeldWorktreeId === worktreeId ||
      hasPendingBackgroundMounts(inputs.backgroundMountTabIdsByWorktree.get(worktreeId) ?? null) ||
      getClientHostedBrowserRows(worktreeId).length > 0
    ) {
      return false
    }
    if (holdsMountedOnlyState(state, worktreeId)) {
      this.heldByWorktree.set(worktreeId, heldInputs(state, worktreeId))
      return false
    }
    this.heldByWorktree.delete(worktreeId)
    return true
  }
}
