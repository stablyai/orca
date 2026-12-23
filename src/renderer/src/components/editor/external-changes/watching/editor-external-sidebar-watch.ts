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
  const selectedHost =
    worktreeId === state.activeWorktreeId
      ? parseExecutionHostId(state.activeWorkspaceExecutionHostId)
      : null
  return { owner, hostId: selectedHost && selectedHost.kind !== 'runtime' ? selectedHost.id : null }
}

/**
 * The Explorer view the watch follows. A Files search keeps the watch, except on a positively local
 * macOS app-data store root, or while the host is unresolved, where it fails closed as before.
 */
export function getExplorerWatchView(
  state: EditorExternalWatchTargetState,
  activeWorktreeId = state.activeWorktreeId
): EditorExternalWatchTargetState['rightSidebarExplorerView'] {
  if (!activeWorktreeId || state.fileSearchStateByWorktree?.[activeWorktreeId]?.active !== true) {
    return state.rightSidebarExplorerView
  }
  const consumer = getSidebarWatchConsumer(state, activeWorktreeId)
  const rows = resolveEditorExternalWatchTargetRows(state, activeWorktreeId, consumer.hostId)
  if (!rows || rows.connectionId === undefined) {
    return 'search'
  }
  // A selected local workspace reports 'local'; FileExplorer classifies it local too.
  const isLocalHost =
    consumer.owner === null &&
    (consumer.hostId === null || consumer.hostId === LOCAL_EXECUTION_HOST_ID) &&
    rows.connectionId === null
  const workspacePath = rows.worktree?.path ?? rows.folderWorkspace?.folderPath ?? null
  // Any store segment on a local Mac is deliberate: a false positive only restores dropping the watch.
  return isMacProtectedWatchRoot(workspacePath, isLocalHost)
    ? 'search'
    : state.rightSidebarExplorerView
}
