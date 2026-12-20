import { useCallback, useEffect } from 'react'
import { registerPaneAgentRestartExecutor } from '@/lib/agent-session/resume/pane-agent-restart'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { isPaneResumingInPlace } from '../session-restore/spawn-deferral/pane-spawn-deferral-registry'
import { usePaneAccountRestartStartup } from '../account-restart/use-pane-account-restart-startup'
import { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'
import { useExitedPaneActions } from '../process-exit/use-exited-pane-actions'
import { useSavedPanePtyBindings } from '../layout/ownership/use-saved-pane-pty-bindings'
import { useReadyPaneAccountRestarts } from '../account-restart/use-ready-pane-account-restarts'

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

  const { handleRestartExitedPane, handleRestartExitedPaneAgent, handleCloseExitedPane } =
    useExitedPaneActions({
      executeClosePane,
      setPaneProcessExitsByPaneId,
      handleRestartPane
    })

  const { panePtyLayoutBindings } = useSavedPanePtyBindings({
    managerRef,
    paneTransportsRef,
    savedLayout,
    tabId
  })

  const findPane = useCallback(
    (leafId: string) =>
      managerRef.current?.getPanes().find((candidate) => candidate.leafId === leafId),
    [managerRef]
  )
  // A chat's Resume or Start new session restarts its pane in place, as an account switch does.
  useEffect(
    () =>
      registerPaneAgentRestartExecutor(tabId, {
        run: (leafId, startup) => {
          const pane = findPane(leafId)
          if (!pane) {
            return false
          }
          handleRestartPane(pane.id, startup, { focus: false })
          return true
        },
        // An ended host terminal has no shell left to stop; the local restart creates a new one.
        hostTerminal: (leafId) => {
          const pane = findPane(leafId)
          const transport = pane ? paneTransportsRef.current.get(pane.id) : undefined
          const ptyId = transport?.isConnected() ? transport.getPtyId() : null
          const remote = ptyId ? parseRemoteRuntimePtyId(ptyId) : null
          return remote?.environmentId
            ? { environmentId: remote.environmentId, handle: remote.handle }
            : null
        },
        terminal: (leafId) => {
          const pane = findPane(leafId)
          const transport = pane ? paneTransportsRef.current.get(pane.id) : undefined
          return {
            ptyId: transport?.getPtyId() ?? null,
            live: transport?.isConnected() ?? false,
            restartPending: isPaneResumingInPlace(makePaneKey(tabId, leafId))
          }
        }
      }),
    [findPane, handleRestartPane, paneTransportsRef, tabId]
  )

  useReadyPaneAccountRestarts({
    consumePendingPaneAccountRestart,
    managerRef,
    paneTransportsRef,
    tabId,
    worktreeId,
    buildAccountRestartStartup,
    handleRestartPane,
    panePtyLayoutBindings
  })

  return { handleRestartExitedPane, handleRestartExitedPaneAgent, handleCloseExitedPane }
}

export type TerminalPaneProcessExitController = ReturnType<typeof useTerminalPaneProcessExitActions>
