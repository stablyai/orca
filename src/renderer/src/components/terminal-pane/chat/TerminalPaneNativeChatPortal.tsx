import { useMemo } from 'react'
import type { PaneEndActions } from '@/components/pane-header/PaneExpandAndClose'
import { createPortal } from 'react-dom'
import { NativeChatView } from '@/components/native-chat/lazy-native-chat-view'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { canContinueAgentSessionInNewSession } from '../session-continuation/terminal-agent-session-continuation'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { getCachedUnifiedTerminalTabForWorktree } from '../controller/tab-state/terminal-unified-tab-lookup'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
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
  // Accepted conversation identity outlives metadata-less status writes in the store.
  const acceptedSessionId = useAppStoreEntry(
    'agentConversationsByPaneKey',
    effectiveChatViewMode ? paneKey : null,
    (entry) => entry?.providerSession?.id ?? null
  )
  const unifiedTabId = useAppStoreFieldsWhen(
    effectiveChatViewMode,
    ['unifiedTabsByWorktree'],
    (store) =>
      getCachedUnifiedTerminalTabForWorktree(store.unifiedTabsByWorktree, worktreeId, tabId)?.id,
    undefined
  )
  const conversationSessionId = chatPaneSessionId ?? acceptedSessionId
  const conversation = paneKey ? `terminal:${paneKey}:${conversationSessionId ?? ''}` : undefined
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
