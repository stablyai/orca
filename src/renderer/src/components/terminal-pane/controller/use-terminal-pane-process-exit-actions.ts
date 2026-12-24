import { useCallback, useRef } from 'react'
import { usePaneAccountRestartStartup } from '../account-restart/use-pane-account-restart-startup'
import { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'
import { useExitedPaneActions } from '../process-exit/use-exited-pane-actions'
import { useSavedPanePtyBindings } from '../layout/ownership/use-saved-pane-pty-bindings'
import { useReadyPaneAccountRestarts } from '../account-restart/use-ready-pane-account-restarts'
import { useMissingFolderPaneRetry } from '../process-exit/use-missing-folder-pane-retry'

import type { TerminalPaneCloseController } from '../layout/close/use-terminal-pane-close-actions'

export function useTerminalPaneProcessExitActions(controller: TerminalPaneCloseController) {
  const {
    clearCodexRestartNotice,
    clearExitedPanePtyLayoutBinding,
    clearRuntimePaneTitle,
    clearTabPtyId,
    consumePendingPaneAccountRestart,
    cwd,
    dispatchNotification,
    executeClosePane,
    initialLayoutRef,
    isActiveRef,
    isVisibleRef,
    markTerminalBell,
    handlePaneProcessDied,
    managerRef,
    onAgentExitedRef,
    onPtyErrorClearedRef,
    onPtyErrorRef,
    onPtyExitRef,
    onPtyRecoveryStateRef,
    paneKittyKeyboardModesRef,
    paneLastThemeModeRef,
    paneMode2031Ref,
    panePtyBindingsRef,
    paneTransportsRef,
    replayingPanesRef,
    savedLayout,
    setCacheTimerStartedAt,
    setPaneProcessExitsByPaneId,
    setRuntimePaneTitle,
    setTerminalError,
    setTerminalErrorsByPaneId,
    showRestoredSessionBanner,
    suppressPtyExit,
    syncPanePtyLayoutBinding,
    tabId,
    updateTabPtyId,
    updateTabTitle,
    worktreeId
  } = controller

  const { buildAccountRestartStartup } = usePaneAccountRestartStartup({ tabId, worktreeId })

  const { handleRestartPane } = usePaneProcessRestart({
    clearCodexRestartNotice,
    clearExitedPanePtyLayoutBinding,
    clearRuntimePaneTitle,
    clearTabPtyId,
    cwd,
    dispatchNotification,
    initialLayoutRef,
    isActiveRef,
    isVisibleRef,
    markTerminalBell,
    handlePaneProcessDied,
    managerRef,
    onAgentExitedRef,
    onPtyErrorClearedRef,
    onPtyErrorRef,
    onPtyExitRef,
    onPtyRecoveryStateRef,
    paneKittyKeyboardModesRef,
    paneLastThemeModeRef,
    paneMode2031Ref,
    panePtyBindingsRef,
    paneTransportsRef,
    replayingPanesRef,
    setCacheTimerStartedAt,
    setRuntimePaneTitle,
    setTerminalError,
    setTerminalErrorsByPaneId,
    showRestoredSessionBanner,
    suppressPtyExit,
    syncPanePtyLayoutBinding,
    tabId,
    updateTabPtyId,
    updateTabTitle,
    worktreeId
  })

  const forgetMissingFolderPaneRef = useRef<(paneId: number) => void>(() => {})
  const handleExternalRestartPane = useCallback<typeof handleRestartPane>(
    (paneId, startup, options) => {
      forgetMissingFolderPaneRef.current(paneId)
      handleRestartPane(paneId, startup, options)
    },
    [handleRestartPane]
  )

  const { handleRestartExitedPane, handleCloseExitedPane } = useExitedPaneActions({
    executeClosePane,
    setPaneProcessExitsByPaneId,
    handleRestartPane: handleExternalRestartPane
  })

  const { panePtyLayoutBindings } = useSavedPanePtyBindings({
    managerRef,
    paneTransportsRef,
    savedLayout,
    tabId
  })

  useReadyPaneAccountRestarts({
    consumePendingPaneAccountRestart,
    managerRef,
    paneTransportsRef,
    tabId,
    worktreeId,
    buildAccountRestartStartup,
    handleRestartPane: handleExternalRestartPane,
    panePtyLayoutBindings
  })

  const { forgetPane } = useMissingFolderPaneRetry({
    terminalErrorsByPaneId: controller.terminalErrorsByPaneId,
    handleRestartPane,
    paneExists: (paneId) =>
      managerRef.current?.getPanes().some((candidate) => candidate.id === paneId) === true
  })
  forgetMissingFolderPaneRef.current = forgetPane

  return { handleRestartExitedPane, handleCloseExitedPane }
}

export type TerminalPaneProcessExitController = ReturnType<typeof useTerminalPaneProcessExitActions>
