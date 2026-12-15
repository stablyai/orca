import { isMacProtectedWatchRoot } from '@/app-shell/platform/passive-macos-app-data-access'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { resolveEditorExternalWatchTargetRows } from './editor-external-watch-target-rows'
import type { EditorExternalWatchTargetState } from './editor-external-watch-targets'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'

export type WatchConsumer = { owner: string | null; hostId: ExecutionHostId | null }

export function getSidebarWatchConsumer(
  state: EditorExternalWatchTargetState,
  worktreeId: string
): WatchConsumer {
  // Why: sidebar watcher must follow the selected worktree's host owner, not the host currently focused in the UI.
  const owner = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  if (owner) {
    return { owner, hostId: toRuntimeExecutionHostId(owner) }
  }
  const selectedHost = parseExecutionHostId(state.activeWorkspaceExecutionHostId)
  return { owner, hostId: selectedHost && selectedHost.kind !== 'runtime' ? selectedHost.id : null }
}

/**
 * The Explorer view the watch follows. A Files search keeps the watch, except on a positively local
 * macOS app-data store root, or while the host is unresolved, where it fails closed as before.
 */
export function getExplorerWatchView(
  state: EditorExternalWatchTargetState
): EditorExternalWatchTargetState['rightSidebarExplorerView'] {
  const activeWorktreeId = state.activeWorktreeId
  if (!activeWorktreeId) {
    return state.rightSidebarExplorerView
  }
  return isExplorerSearchWatchSuppressed(state, activeWorktreeId)
    ? 'search'
    : state.rightSidebarExplorerView
}

/**
 * Whether an active search under `searchStateKey` must drop the watch: only on a positively
 * local macOS app-data store root, or while the host is unresolved (fail closed).
 */
export function isExplorerSearchWatchSuppressed(
  state: EditorExternalWatchTargetState,
  searchStateKey: string
): boolean {
  const activeWorktreeId = state.activeWorktreeId
  if (!activeWorktreeId || state.fileSearchStateByWorktree?.[searchStateKey]?.active !== true) {
    return false
  }
  const consumer = getSidebarWatchConsumer(state, activeWorktreeId)
  const rows = resolveEditorExternalWatchTargetRows(state, activeWorktreeId, consumer.hostId)
  if (!rows || rows.connectionId === undefined) {
    return true
  }
  // A selected local workspace reports 'local'; FileExplorer classifies it local too.
  const isLocalHost =
    consumer.owner === null &&
    (consumer.hostId === null || consumer.hostId === LOCAL_EXECUTION_HOST_ID) &&
    rows.connectionId === null
  const workspacePath = rows.worktree?.path ?? rows.folderWorkspace?.folderPath ?? null
  // Any store segment on a local Mac is deliberate: a false positive only restores dropping the watch.
  return isMacProtectedWatchRoot(workspacePath, isLocalHost)
}

/** The floating panel shows its file-explorer tab: it needs the same watch the sidebar explorer gets. */
export function isFloatingExplorerVisible(state: EditorExternalWatchTargetState): boolean {
  if (!selectFloatingWorkspacePanelVisible(state)) {
    return false
  }
  const explorerTabIds = new Set(
    (state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? [])
      .filter((tab) => tab.contentType === 'file-explorer')
      .map((tab) => tab.id)
  )
  if (explorerTabIds.size === 0) {
    return false
  }
  return (state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []).some(
    (group) => group.activeTabId !== null && explorerTabIds.has(group.activeTabId)
  )
}

export function addWatchConsumer(
  consumersByWorktreeId: Map<string, Map<string, WatchConsumer>>,
  worktreeId: string,
  consumer: WatchConsumer
): void {
  let consumers = consumersByWorktreeId.get(worktreeId)
  if (!consumers) {
    consumers = new Map()
    consumersByWorktreeId.set(worktreeId, consumers)
  }
  consumers.set(`${consumer.owner ?? ''}::${consumer.hostId ?? ''}`, consumer)
}
