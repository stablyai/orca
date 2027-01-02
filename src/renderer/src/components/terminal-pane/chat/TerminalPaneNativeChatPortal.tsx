import { useEffect, useMemo, useState } from 'react'
import type { PaneEndActions } from '@/components/pane-header/PaneExpandAndClose'
import { createPortal } from 'react-dom'
import { NativeChatView } from '@/components/native-chat/lazy-native-chat-view'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { ensureRemovedChatTabsReleaser } from '@/components/native-chat/pane/routing/native-chat-closed-tab-release'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { canContinueAgentSessionInNewSession } from '../session-continuation/terminal-agent-session-continuation'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { getCachedUnifiedTerminalTabForWorktree } from '../controller/tab-state/terminal-unified-tab-lookup'
import { useAppStore } from '@/store/index'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { resolvePaneAgentSessionId } from '../../../lib/agent-session/identity/pane-agent-session-id'
import { NativeChatPaneCover } from './NativeChatPaneCover'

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
  const { isActive, isRendererVisible, tabId, worktreeId } = tabSurface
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
  const paneKey = chatPane ? makePaneKey(tabId, chatPane.leafId) : null
  const chatPaneSessionId = useAppStore((state) =>
    effectiveChatViewMode && paneKey ? resolvePaneAgentSessionId(state, paneKey) : null
  )
  // Keep the last resolved session ID for this pane across metadata-less status writes.
  const [keptSession, setKeptSession] = useState<{
    paneKey: string | null
    sessionId: string | null
  }>({ paneKey, sessionId: chatPaneSessionId })
  let shownSessionId = keptSession.sessionId
  if (keptSession.paneKey !== paneKey) {
    shownSessionId = chatPaneSessionId
    setKeptSession({ paneKey, sessionId: chatPaneSessionId })
  } else if (chatPaneSessionId !== null && chatPaneSessionId !== keptSession.sessionId) {
    shownSessionId = chatPaneSessionId
    setKeptSession({ paneKey, sessionId: chatPaneSessionId })
  }
  const unifiedTabId = useAppStoreFieldsWhen(
    effectiveChatViewMode,
    ['unifiedTabsByWorktree'],
    (store) =>
      getCachedUnifiedTerminalTabForWorktree(store.unifiedTabsByWorktree, worktreeId, tabId)?.id,
    undefined
  )
  useEffect(() => {
    if (unifiedTabId) {
      ensureRemovedChatTabsReleaser()
    }
  }, [unifiedTabId])
  const conversation = paneKey ? `terminal:${paneKey}:${shownSessionId ?? ''}` : undefined
  const viewTab = useMemo(
    () => (unifiedTabId ? { tabId: unifiedTabId, worktreeId, conversation } : null),
    [unifiedTabId, worktreeId, conversation]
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
      <NativeChatViewTabContext value={viewTab}>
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
          readTerminalDraft={readNativeChatTerminalDraft}
          contextMenuActions={contextMenuActions}
        />
      </NativeChatViewTabContext>
    </NativeChatPaneCover>,
    chatPane.container,
    `native-chat-${tabId}-${chatPane.leafId}`
  )
}
