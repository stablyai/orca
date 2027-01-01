import { useMemo } from 'react'
import type { PaneEndActions } from '@/components/pane-header/PaneExpandAndClose'
import { createPortal } from 'react-dom'
import { NativeChatView } from '@/components/native-chat/lazy-native-chat-view'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { canContinueAgentSessionInNewSession } from '../session-continuation/terminal-agent-session-continuation'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { useAppStore } from '@/store/index'
import { resolvePaneAgentSessionId } from '../../../lib/agent-session/identity/pane-agent-session-id'
import { NativeChatPaneCover } from './NativeChatPaneCover'
import { nativeChatTerminalScreen } from './native-chat-terminal-screen'

export function TerminalPaneNativeChatPortal({
  paneEndActions,
  tabSurface,
  expansion,
  chat,
  paneMenu,
  activeView,
  chatView
}: Pick<
  TerminalPaneGroups,
  'tabSurface' | 'expansion' | 'chat' | 'paneMenu' | 'activeView' | 'chatView'
> & { paneEndActions: (paneId: number) => PaneEndActions }): React.JSX.Element | null {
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
  const terminal = chatPane?.terminal
  const terminalScreen = useMemo(
    () => (terminal ? nativeChatTerminalScreen(terminal) : undefined),
    [terminal]
  )
  if (!effectiveChatViewMode || !chatPane?.container) {
    return null
  }

  const contextMenuActions = {
    onSplitRight: () => contextMenu.runForPane(chatPane.id, contextMenu.onSplitRight),
    onSplitDown: () => contextMenu.runForPane(chatPane.id, contextMenu.onSplitDown),
    canEqualizePaneSizes: managedPanes.length > 1 && expandedPaneId === null,
    onEqualizePaneSizes: () => contextMenu.runForPane(chatPane.id, contextMenu.onEqualizePaneSizes),
    onHandOff: canContinueAgentSessionInNewSession(resolveAgentForLeaf(chatPane.leafId))
      ? () => contextMenu.runForPane(chatPane.id, contextMenu.onContinueAgentSessionInNewSession)
      : undefined,
    onCopyAgentSessionContext: () =>
      void contextMenu.runForPane(chatPane.id, contextMenu.onCopyAgentSessionContext),
    onCopyTerminalId: () => void contextMenu.runForPane(chatPane.id, contextMenu.onCopyTerminalId),
    onCopyPaneId: () => void contextMenu.runForPane(chatPane.id, contextMenu.onCopyPaneId),
    canCopyAgentSessionId: chatPaneSessionId !== null,
    onCopyAgentSessionId: () =>
      void contextMenu.runForPane(chatPane.id, contextMenu.onCopyAgentSessionId),
    ...paneEndActions(chatPane.id)
  }

  return createPortal(
    <NativeChatPaneCover pane={chatPane}>
      <NativeChatView.WithFallback
        fallback={null}
        terminalTabId={tabId}
        isVisible={isRendererVisible}
        isFocusedGroup={isActive && activePaneIsChatLeaf}
        paneKey={makePaneKey(tabId, chatPane.leafId)}
        targetPtyId={chatPanePtyId}
        launchAgent={chatPaneLaunchAgent}
        resolvedAgent={chatPaneResolvedAgent}
        ownsTabWideLaunchDraft={chatPaneOwnsTabWideLaunchDraft}
        onSwitchToTerminal={switchNativeChatToTerminal}
        terminalScreen={terminalScreen}
        readTerminalDraft={readNativeChatTerminalDraft}
        contextMenuActions={contextMenuActions}
      />
    </NativeChatPaneCover>,
    chatPane.container,
    `native-chat-${tabId}-${chatPane.leafId}`
  )
}
