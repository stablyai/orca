import { useState } from 'react'
import { useMobileFileTapHandlers } from './use-mobile-file-tap-handlers'
import { useBackClaim } from '../../navigation/use-back-claim'
import { resolveMobileNativeChatSessionId } from '../../session/native-chat/conversation/mobile-native-chat-eligibility'
import { useProvideSessionScreenHandlers } from '../../session/session-screen-handlers'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileSessionTerminalSendActionsModel } from '../../terminal/session/input-controls/use-mobile-session-terminal-send-actions'

export function useMobileSessionFileActions(scope: MobileSessionTerminalSendActionsModel) {
  const {
    hostId,
    worktreeId,
    routeWorktreeName,
    client,
    sessionTabsRef,
    activeSessionTabIdRef,
    terminalCwdRef,
    activeHandleRef,
    activeSessionTab,
    activeSessionTabTypeRef,
    switchSessionTabRef,
    switchTab,
    handleCreateBrowserRef,
    scheduleDelayedAction,
    nativeChatSendError,
    fetchSessionTabs,
    getSendCompletionGeneration,
    sessionTabs
  } = scope
  // The tab a file/artifact tap switched away from, so Back returns there instead of leaving the workspace.
  const [tapReturn, setTapReturn] = useState<{
    fromTabId: string
    openedTabId?: string
    openedBrowserPageId?: string
  } | null>(null)
  const returnTab =
    tapReturn &&
    activeSessionTab &&
    (activeSessionTab.id === tapReturn.openedTabId ||
      (activeSessionTab.type === 'browser' &&
        tapReturn.openedBrowserPageId !== undefined &&
        activeSessionTab.browserPageId === tapReturn.openedBrowserPageId))
      ? sessionTabs.find((tab) => tab.id === tapReturn.fromTabId)
      : undefined
  useBackClaim(
    returnTab
      ? () => {
          switchSessionTabRef.current?.(returnTab)
          setTapReturn(null)
          return true
        }
      : null
  )
  const { handleFileTap, handleNativeChatFileTap } = useMobileFileTapHandlers<MobileSessionTab>({
    client,
    hostId,
    worktreeId,
    worktreeName: routeWorktreeName,
    nativeChatSessionId: resolveMobileNativeChatSessionId(activeSessionTab),
    structuredAttachments: activeSessionTab?.type === 'agent-session',
    activeHandleRef,
    terminalCwdRef,
    openBrowser: (url) => {
      const fromTabId = activeSessionTabIdRef.current
      void handleCreateBrowserRef.current?.(url, undefined, (openedBrowserPageId) => {
        if (fromTabId) {
          setTapReturn({ fromTabId, openedBrowserPageId })
        }
      })
    },
    fetchSessionTabs,
    getSessionTabs: () => sessionTabsRef.current,
    getActiveSessionTabId: () => activeSessionTabIdRef.current,
    getActiveSessionTabType: () => activeSessionTabTypeRef.current,
    switchSessionTab: (tab) => {
      // Activation only runs while the tapped-from tab is still active.
      const fromTabId = activeSessionTabIdRef.current
      switchSessionTabRef.current?.(tab)
      if (fromTabId && fromTabId !== tab.id) {
        setTapReturn({ fromTabId, openedTabId: tab.id })
      }
    },
    scheduleDelayedAction,
    reportChatTapFailure: nativeChatSendError.show,
    getSendCompletionGeneration
  })

  useProvideSessionScreenHandlers(hostId, worktreeId, {
    onResumedTerminal: switchTab
  })

  return {
    handleFileTap,
    handleNativeChatFileTap
  }
}

export type MobileSessionFileActionsModel = MobileSessionTerminalSendActionsModel &
  ReturnType<typeof useMobileSessionFileActions>
