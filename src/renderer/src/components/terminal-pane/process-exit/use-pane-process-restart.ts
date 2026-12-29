import { useCallback } from 'react'
import { useAppStore } from '../../../store'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { connectPanePty } from '../pty-connection/connect-pane-pty'
import { releasePaneTransportForRestart } from './pane-restart-transport-handoff'
import { holdPaneResumeInPlace } from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import { clearPaneTerminalError } from '../errors/terminal-error-accumulation'
import type { PtyConnectionDeps } from '../pty-connection/pty-connection-deps'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { clearRetainedInlineScrollback } from '../snapshots/terminal-scrollback-ref-hydration'

export function usePaneProcessRestart({
  tabSurface,
  paneHost,
  chatOwner,
  errors,
  paneProcess,
  ptyCallbacks,
  storeActions,
  launch,
  bannerActions,
  startupActions,
  ptyBindings
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'chatOwner'
  | 'errors'
  | 'paneProcess'
  | 'ptyCallbacks'
  | 'storeActions'
  | 'launch'
  | 'bannerActions'
  | 'startupActions'
  | 'ptyBindings'
>) {
  const { cwd, useWorkspaceDefaultCwd, isActiveRef, isVisibleRef, tabId, worktreeId } = tabSurface
  const {
    managerRef,
    paneKittyKeyboardModesRef,
    paneLastThemeModeRef,
    paneMode2031Ref,
    panePtyBindingsRef,
    paneTransportsRef,
    replayingPanesRef
  } = paneHost
  const { onAgentExitedRef } = chatOwner
  const { setTerminalError, setTerminalErrorsByPaneId } = errors
  const { clearPaneProcessExit, handlePaneProcessDied } = paneProcess
  const { onPtyErrorClearedRef, onPtyErrorRef, onPtyRecoveryStateRef } = ptyCallbacks
  const {
    clearCodexRestartNotice,
    clearRuntimePaneTitle,
    clearTabPtyId,
    markTerminalBell,
    setRuntimePaneTitle,
    suppressPtyExit,
    updateTabPtyId,
    updateTabTitle
  } = storeActions
  const { initialLayoutRef } = launch
  const { showRestoredSessionBanner } = bannerActions
  const { dispatchNotification, onPtyExitRef, setCacheTimerStartedAt } = startupActions
  const { clearExitedPanePtyLayoutBinding, syncPanePtyLayoutBinding } = ptyBindings
  const handleRestartPane = useCallback(
    (paneId: number, startup: PtyConnectionDeps['startup'], options: { focus: boolean }) => {
      const manager = managerRef.current
      const pane = manager?.getPanes().find((candidate) => candidate.id === paneId)
      if (!manager || !pane) {
        return
      }
      // Activation must not fork the retained conversation while its replacement has no PTY.
      const releaseResumeInPlace = holdPaneResumeInPlace(
        makePaneKey(tabId, pane.leafId),
        () => true
      )
      try {
        const transport = paneTransportsRef.current.get(paneId)
        const panePtyBinding = panePtyBindingsRef.current.get(paneId)
        const existingPtyId = transport?.getPtyId()
        if (existingPtyId) {
          suppressPtyExit(existingPtyId)
          clearCodexRestartNotice(existingPtyId)
          clearTabPtyId(tabId, existingPtyId)
        }
        clearPaneProcessExit(paneId)
        panePtyBinding?.dispose()
        panePtyBindingsRef.current.delete(paneId)
        syncPanePtyLayoutBinding(paneId, null)
        const replacesPtyId = releasePaneTransportForRestart(transport)
        paneTransportsRef.current.delete(paneId)
        setCacheTimerStartedAt(makePaneKey(tabId, pane.leafId), null)
        setTerminalError(null)
        setTerminalErrorsByPaneId((current) => clearPaneTerminalError(current, paneId))
        const newPaneBinding = connectPanePty(pane, manager, {
          tabId,
          worktreeId,
          cwd,
          useWorkspaceDefaultCwd,
          startup,
          releaseResumeInPlace,
          ...(replacesPtyId ? { replacesPtyId } : {}),
          restartsPane: true,
          mountFollowsTerminalPark: false,
          invalidateRetainedInlineScrollback: (leafId) => {
            initialLayoutRef.current = clearRetainedInlineScrollback(
              initialLayoutRef.current,
              leafId
            )
          },
          paneTransportsRef,
          paneMode2031Ref,
          paneKittyKeyboardModesRef,
          paneLastThemeModeRef,
          replayingPanesRef,
          isActiveRef,
          isVisibleRef,
          onPtyExitRef,
          onAgentExitedRef,
          onPtyErrorRef,
          onPtyErrorClearedRef,
          onPaneProcessDied: handlePaneProcessDied,
          clearPaneProcessExit,
          onPtyRecoveryStateRef,
          clearTabPtyId,
          consumeSuppressedPtyExit: useAppStore.getState().consumeSuppressedPtyExit,
          isPtyShutdownPending: useAppStore.getState().isPtyShutdownPending,
          updateTabTitle,
          setRuntimePaneTitle,
          clearRuntimePaneTitle,
          updateTabPtyId,
          markTerminalBell,
          onShowSessionRestoredBanner: showRestoredSessionBanner,
          dispatchNotification,
          setCacheTimerStartedAt,
          syncPanePtyLayoutBinding,
          clearExitedPanePtyLayoutBinding
        })
        panePtyBindingsRef.current.set(paneId, newPaneBinding)
        if (options.focus) {
          manager.setActivePane(paneId, { focus: true })
        }
      } catch (error) {
        releaseResumeInPlace()
        throw error
      }
    },
    [
      clearCodexRestartNotice,
      clearExitedPanePtyLayoutBinding,
      clearPaneProcessExit,
      clearRuntimePaneTitle,
      clearTabPtyId,
      cwd,
      dispatchNotification,
      handlePaneProcessDied,
      initialLayoutRef,
      isActiveRef,
      isVisibleRef,
      markTerminalBell,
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
      showRestoredSessionBanner,
      suppressPtyExit,
      syncPanePtyLayoutBinding,
      tabId,
      updateTabPtyId,
      updateTabTitle,
      worktreeId,
      setTerminalErrorsByPaneId,
      useWorkspaceDefaultCwd
    ]
  )
  return { handleRestartPane }
}
