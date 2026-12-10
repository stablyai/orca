import { Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { canContinueAgentSessionInNewSession } from '../session-continuation/terminal-agent-session-continuation'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'
import { shallow } from 'zustand/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  canPaneOfferAgentId,
  resolvePaneAgentSessionId
} from '../../../lib/agent-session/identity/pane-agent-session-id'
import { canOwnerResolveSleepingAgentId } from '../../../lib/agent-session/identity/sleeping-agent-id-owner'
import { NativeChatPaneCover } from './NativeChatPaneCover'

const NativeChatView = lazy(() => import('../../native-chat/NativeChatView'))

export function TerminalPaneNativeChatPortal({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const {
    chatPane,
    chatPaneLaunchAgent,
    chatPaneOwnsTabWideLaunchDraft,
    chatPanePtyId,
    chatPaneResolvedAgent,
    contextMenu,
    effectiveChatViewMode,
    expandedPaneId,
    activePaneIsChatLeaf,
    isActive,
    isRendererVisible,
    managedPanes,
    paneTitles,
    readNativeChatTerminalDraft,
    resolveAgentForLeaf,
    switchNativeChatToTerminal,
    tabId,
    worktreeId
  } = controller
  const { canCopyAgentSessionId, canCopyOrcaSessionId } = useAppStoreWithHostStatuses(
    (state, statuses) => {
      if (!effectiveChatViewMode || !chatPane) {
        return { canCopyAgentSessionId: false, canCopyOrcaSessionId: false }
      }
      const paneKey = makePaneKey(tabId, chatPane.leafId)
      return {
        canCopyAgentSessionId: resolvePaneAgentSessionId(state, paneKey) !== null,
        canCopyOrcaSessionId: canPaneOfferAgentId(state, paneKey, () =>
          canOwnerResolveSleepingAgentId(state, statuses, worktreeId)
        )
      }
    },
    shallow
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
    onSetTitle: () => contextMenu.runForPane(chatPane.id, contextMenu.onSetTitle),
    canClearPaneTitle: Boolean(paneTitles[chatPane.id]),
    onClearPaneTitle: () => contextMenu.runForPane(chatPane.id, contextMenu.onClearPaneTitle),
    onCopyTerminalId: () => void contextMenu.runForPane(chatPane.id, contextMenu.onCopyTerminalId),
    onCopyPaneId: () => void contextMenu.runForPane(chatPane.id, contextMenu.onCopyPaneId),
    canCopyAgentSessionId,
    onCopyAgentSessionId: () =>
      void contextMenu.runForPane(chatPane.id, contextMenu.onCopyAgentSessionId),
    canClosePane: managedPanes.length > 1,
    onClosePane: () => contextMenu.runForPane(chatPane.id, contextMenu.onClosePane)
  }
  const resolveOrcaSessionId = canCopyOrcaSessionId
    ? () => contextMenu.runForPane(chatPane.id, contextMenu.agentIdCopy.resolve)
    : undefined

  return createPortal(
    <NativeChatPaneCover pane={chatPane}>
      <Suspense fallback={null}>
        <NativeChatView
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
          resolveOrcaSessionId={resolveOrcaSessionId}
        />
      </Suspense>
    </NativeChatPaneCover>,
    chatPane.container,
    `native-chat-${tabId}-${chatPane.leafId}`
  )
}
