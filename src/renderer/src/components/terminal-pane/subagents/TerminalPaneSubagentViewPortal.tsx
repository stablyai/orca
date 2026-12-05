import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTerminalSubagentView } from '@/lib/agent-session/navigation/terminal-subagent-view-state'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'

const TerminalSubagentTranscriptOverlay = lazy(() =>
  import('./TerminalSubagentTranscriptOverlay').then((module) => ({
    default: module.TerminalSubagentTranscriptOverlay
  }))
)

function TerminalLeafSubagentPortal({
  pane,
  tabId,
  isVisible,
  isFocusedPane,
  alsoCoveredByNativeChat
}: {
  pane: ManagedPane
  tabId: string
  isVisible: boolean
  isFocusedPane: boolean
  alsoCoveredByNativeChat: boolean
}): React.JSX.Element | null {
  const paneKey = makePaneKey(tabId, pane.leafId)
  const openView = useTerminalSubagentView(paneKey)
  if (!openView || !pane.container) {
    return null
  }
  return createPortal(
    <Suspense
      fallback={<div className="native-chat-pane-shell absolute inset-0 z-30 bg-chat-canvas" />}
    >
      <TerminalSubagentTranscriptOverlay
        pane={pane}
        paneKey={paneKey}
        tabId={tabId}
        openView={openView}
        isVisible={isVisible}
        isFocusedPane={isFocusedPane}
        alsoCoveredByNativeChat={alsoCoveredByNativeChat}
      />
    </Suspense>,
    pane.container,
    `terminal-subagent-${tabId}-${pane.leafId}`
  )
}

export function TerminalPaneSubagentViewPortal({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element {
  const {
    activePane,
    chatPane,
    effectiveChatViewMode,
    isActive,
    isRendererVisible,
    managedPanes,
    tabId
  } = controller
  return (
    <>
      {managedPanes.map((pane) => (
        <TerminalLeafSubagentPortal
          key={pane.leafId}
          pane={pane}
          tabId={tabId}
          isVisible={isRendererVisible}
          isFocusedPane={isActive && activePane?.leafId === pane.leafId}
          alsoCoveredByNativeChat={Boolean(
            effectiveChatViewMode && chatPane?.leafId === pane.leafId
          )}
        />
      ))}
    </>
  )
}
