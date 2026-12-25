import { useTerminalLinkActionDismissal } from '../links/use-terminal-link-action-dismissal'
import { useHostTerminalLayoutReconciliation } from '../layout/reconciliation/use-host-terminal-layout-reconciliation'
import { useTerminalPaneActivityIsolation } from '../layout/isolation/use-terminal-pane-activity-isolation'
import { useRef } from 'react'
import { useTerminalPaneProcessExitActions } from './use-terminal-pane-process-exit-actions'
import type { TerminalPaneMountedController } from '../mounting/use-terminal-pane-lifecycle-stage'

export function useTerminalPaneReconciliation(controller: TerminalPaneMountedController) {
  const {
    activityIsolationSnapshotRef,
    closeTerminalLinkActions,
    containerRef,
    executeClosePane,
    expandedPaneIdRef,
    hostRetiredLeafIdsRef,
    isActive,
    isRendererVisible,
    isolatedPaneKey,
    managerRef,
    terminalManager,
    paneCount,
    paneLayoutRevision,
    paneTransportsRef,
    pendingPaneSizeRefreshFrameIdsRef,
    persistLayoutSnapshot,
    ptyRecoveryStatesByPaneId,
    restoredLayout,
    suppressLayoutPersistRef,
    tabId,
    toggleExpandPane,
    worktreeId
  } = controller
  // Retain the last host layout to prove leaf retirement, which may wait for PTY exit.
  const hostLayoutLeafIdsRef = useRef<ReadonlySet<string>>(new Set())

  useTerminalLinkActionDismissal({
    closeTerminalLinkActions,
    isActive,
    isRendererVisible,
    paneLayoutRevision
  })

  useHostTerminalLayoutReconciliation({
    terminalManager,
    executeClosePane,
    expandedPaneIdRef,
    hostRetiredLeafIdsRef,
    isActive,
    managerRef,
    paneCount,
    paneTransportsRef,
    persistLayoutSnapshot,
    ptyRecoveryStatesByPaneId,
    restoredLayout,
    suppressLayoutPersistRef,
    tabId,
    toggleExpandPane,
    worktreeId,
    hostLayoutLeafIdsRef
  })

  useTerminalPaneActivityIsolation({
    terminalManager,
    activityIsolationSnapshotRef,
    containerRef,
    isolatedPaneKey,
    managerRef,
    paneCount,
    pendingPaneSizeRefreshFrameIdsRef,
    tabId
  })

  const processExitActions = useTerminalPaneProcessExitActions(controller)

  return processExitActions
}
