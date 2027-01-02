import { noopUnsubscribe } from '../web-storage'

// A paired web client receives no desktop terminal or session-tab routing events.
export function createWebUiTerminalRoutingApi() {
  return {
    onSplitTerminal: () => noopUnsubscribe,
    onRenameTerminal: () => noopUnsubscribe,
    onSetTabViewMode: () => noopUnsubscribe,
    onSetPaneTitle: () => noopUnsubscribe,
    onDismissWorkspaceOverlays: () => noopUnsubscribe,
    onFocusTerminal: () => noopUnsubscribe,
    onFocusEditorTab: () => noopUnsubscribe,
    onCloseSessionTab: () => noopUnsubscribe,
    onSessionTabCloseRequest: () => noopUnsubscribe,
    respondSessionTabClose: () => {},
    onMoveSessionTab: () => noopUnsubscribe,
    onOpenFileFromMobile: () => noopUnsubscribe,
    onRevealEditorTabFromRuntime: () => noopUnsubscribe,
    onOpenDiffFromMobile: () => noopUnsubscribe,
    onCloseTerminal: () => noopUnsubscribe,
    onTerminalTabCloseRequest: () => noopUnsubscribe,
    respondTerminalTabClose: () => {}
  }
}
