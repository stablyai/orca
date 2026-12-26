import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { canContinueAgentSessionInNewSession } from '../session-continuation/terminal-agent-session-continuation'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { useAppStore } from '@/store/index'
import { resolvePaneAgentSessionId } from '../../../lib/agent-session/identity/pane-agent-session-id'
import { NativeChatPaneCover } from './NativeChatPaneCover'
import { NativeChatRunPaneContext } from '../../native-chat/messages/disclosure/native-chat-run-pane-context'

const NativeChatView = lazy(() => import('../../native-chat/NativeChatView'))

export function TerminalPaneNativeChatPortal({
  tabSurface,
  expansion,
  chat,
  paneMenu,
  activeView,
  chatView
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'expansion' | 'chat' | 'paneMenu' | 'activeView' | 'chatView'
>): React.JSX.Element | null {
  const { isActive, isRendererVisible, tabId } = tabSurface
  const { expandedPaneId } = expansion
  const { effectiveChatViewMode, readNativeChatTerminalDraft, switchNativeChatToTerminal } = chat
  const { contextMenu } = paneMenu
  const { managedPanes } = activeView
  const {
    chatPane,
    chatPaneLaunchAgent,
    chatPaneOwnsTabWideLaunchDraft,
    chatPanePtyId,
    chatPaneResolvedAgent,
    activePaneIsChatLeaf,
    resolveAgentForLeaf
  } = chatView
  const chatPaneSessionId = useAppStore((state) =>
    effectiveChatViewMode && chatPane
      ? resolvePaneAgentSessionId(state, makePaneKey(tabId, chatPane.leafId))
      : null
  )
  if (!effectiveChatViewMode || !chatPane?.container) {
    return null
  }

  const contextMenuActions = {
    onSplitRight: () => contextMenu.runForPane(chatPane.id, contextMenu.onSplitRight),
    onSplitDown: () => contextMenu.runForPane(chatPane.id, contextMenu.onSplitDown),
    canEqualizePaneSizes: managedPanes.length > 1 && expandedPaneId === null,
    onEqualizePaneSizes: () => contextMenu.runForPane(chatPane.id, contextMenu.onEqualizePaneSizes),
    canExpandPane: managedPanes.length > 1,
    isPaneExpanded: expandedPaneId === chatPane.id,
    onToggleExpand: () => contextMenu.runForPane(chatPane.id, contextMenu.onToggleExpand),
    canContinueAgentSessionInNewSession: canContinueAgentSessionInNewSession(
      resolveAgentForLeaf(chatPane.leafId)
    ),
    onContinueAgentSessionInNewSession: () =>
      contextMenu.runForPane(chatPane.id, contextMenu.onContinueAgentSessionInNewSession),
    onCopyAgentSessionContext: () =>
      void contextMenu.runForPane(chatPane.id, contextMenu.onCopyAgentSessionContext),
    onCopyTerminalId: () => void contextMenu.runForPane(chatPane.id, contextMenu.onCopyTerminalId),
    onCopyPaneId: () => void contextMenu.runForPane(chatPane.id, contextMenu.onCopyPaneId),
    canCopyAgentSessionId: chatPaneSessionId !== null,
    onCopyAgentSessionId: () =>
      void contextMenu.runForPane(chatPane.id, contextMenu.onCopyAgentSessionId),
    canClosePane: managedPanes.length > 1,
    onClosePane: () => contextMenu.runForPane(chatPane.id, contextMenu.onClosePane)
  }

  const paneKey = makePaneKey(tabId, chatPane.leafId)
  return createPortal(
    <NativeChatPaneCover pane={chatPane}>
      <NativeChatRunPaneContext value={paneKey}>
        <Suspense fallback={null}>
          <NativeChatView
            terminalTabId={tabId}
            isVisible={isRendererVisible}
            isFocusedGroup={isActive && activePaneIsChatLeaf}
            paneKey={paneKey}
            targetPtyId={chatPanePtyId}
            launchAgent={chatPaneLaunchAgent}
            resolvedAgent={chatPaneResolvedAgent}
            ownsTabWideLaunchDraft={chatPaneOwnsTabWideLaunchDraft}
            onSwitchToTerminal={switchNativeChatToTerminal}
            readTerminalDraft={readNativeChatTerminalDraft}
            contextMenuActions={contextMenuActions}
          />
        </Suspense>
      </NativeChatRunPaneContext>
    </NativeChatPaneCover>,
    chatPane.container,
    `native-chat-${tabId}-${chatPane.leafId}`
  )
}
