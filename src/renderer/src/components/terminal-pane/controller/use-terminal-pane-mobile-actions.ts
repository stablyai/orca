import { useMobileTerminalFitActions } from '../viewport/use-mobile-terminal-fit-actions'
import { useTerminalPrimarySelectionActions } from '../input/selection/use-terminal-primary-selection-actions'
import { useTerminalPaneHeaderActions } from '../titles/use-terminal-pane-header-actions'
import type { TerminalPaneContextController } from './use-terminal-pane-context-actions'

export function useTerminalPaneMobileActions(controller: TerminalPaneContextController) {
  const {
    cwd,
    expandedPaneIdRef,
    isVisibleRef,
    managerRef,
    paneCwdRef,
    paneTransportsRef,
    refreshMobileOverlays,
    setTerminalError,
    settingsRef,
    tabId,
    toggleExpandPane,
    worktreeId
  } = controller
  const { restorePaneTerminalFit, restoreAllTerminalFits } = useMobileTerminalFitActions({
    isVisibleRef,
    managerRef,
    paneTransportsRef,
    refreshMobileOverlays,
    settingsRef
  })
  const {
    terminalShouldHandleMiddleClick,
    handlePrimarySelectionMiddleMouseDown,
    handlePrimarySelectionAuxClick
  } = useTerminalPrimarySelectionActions({
    managerRef,
    paneTransportsRef,
    setTerminalError,
    settingsRef,
    tabId,
    worktreeId
  })
  const { activatePaneTitleInteraction, splitTerminalPaneFromHeader, beginPaneDragFromHeader } =
    useTerminalPaneHeaderActions({
      managerRef,
      paneTransportsRef,
      paneCwdRef,
      cwd,
      worktreeId,
      tabId,
      expandedPaneIdRef,
      toggleExpandPane
    })

  return {
    restorePaneTerminalFit,
    restoreAllTerminalFits,
    terminalShouldHandleMiddleClick,
    handlePrimarySelectionMiddleMouseDown,
    handlePrimarySelectionAuxClick,
    activatePaneTitleInteraction,
    splitTerminalPaneFromHeader,
    beginPaneDragFromHeader
  }
}

export type TerminalPaneMobileController = TerminalPaneContextController &
  ReturnType<typeof useTerminalPaneMobileActions>
