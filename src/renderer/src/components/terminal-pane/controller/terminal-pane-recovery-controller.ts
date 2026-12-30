import type { TerminalPaneController } from './use-terminal-pane-controller'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function terminalPaneRecoveryController({
  tabSurface,
  paneHost,
  errors,
  paneProcess,
  activeView,
  expansion,
  chat,
  chatView
}: TerminalPaneGroups): TerminalPaneController {
  const coveredByChat = chat.effectiveChatViewMode ? chatView.chatPane?.id : undefined
  return {
    worktreeId: tabSurface.worktreeId,
    isVisible: tabSurface.isVisible,
    isolatedPaneKey: tabSurface.isolatedPaneKey,
    paneTransportsRef: paneHost.paneTransportsRef,
    setTerminalError: errors.setTerminalError,
    setTerminalErrorsByPaneId: errors.setTerminalErrorsByPaneId,
    ptyRecoveryStatesByPaneId: paneProcess.ptyRecoveryStatesByPaneId,
    wslStartWaitingPaneIds: paneProcess.wslStartWaitingPaneIds,
    setWslStartWaitingPaneIds: paneProcess.setWslStartWaitingPaneIds,
    managedPanes: activeView.managedPanes,
    showSshReconnectOverlay: activeView.showSshReconnectOverlay,
    isPaneInView: (paneId) =>
      tabSurface.isRendererVisible &&
      paneId !== coveredByChat &&
      (expansion.expandedPaneId ?? paneId) === paneId
  }
}
