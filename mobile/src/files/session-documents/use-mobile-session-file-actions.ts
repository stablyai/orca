import { useState } from 'react'
import { Platform } from 'react-native'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMobileFileTapHandlers } from './use-mobile-file-tap-handlers'
import { resolveMobileNativeChatSessionId } from '../../session/native-chat/conversation/mobile-native-chat-eligibility'
import { useProvideSessionScreenHandlers } from '../../session/session-screen-handlers'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileSessionTerminalInputModel } from '../../terminal/session/input-controls/use-mobile-session-terminal-input'
import { isGestureMouseTrackingMode } from '../../terminal/session/input-controls/terminal-gesture-input-policy'

type MobileSessionFileActionsScope = Pick<
  MobileSessionTerminalInputModel,
  | 'hostId'
  | 'worktreeId'
  | 'sessionTabs'
  | 'tabSwitchSeqRef'
  | 'switchSessionTab'
  | 'requestLeaveSession'
  | 'dictationLeaveHold'
  | 'getDirtyMarkdownDrafts'
  | 'routeWorktreeName'
  | 'client'
  | 'sessionTabsRef'
  | 'activeSessionTabIdRef'
  | 'terminalCwdRef'
  | 'activeHandleRef'
  | 'activeSessionTab'
  | 'activeSessionTabTypeRef'
  | 'ptyModesRef'
  | 'switchSessionTabRef'
  | 'switchTab'
  | 'scheduleDelayedAction'
  | 'nativeChatSendError'
  | 'fetchSessionTabs'
  | 'getSendCompletionGeneration'
  | 'getTerminalInteractionGeneration'
  | 'getLiveInteractionGeneration'
  | 'handleTerminalTap'
  | 'handleTerminalInput'
>

export function useMobileSessionFileActions(scope: MobileSessionFileActionsScope) {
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
    ptyModesRef,
    switchSessionTabRef,
    switchTab,
    scheduleDelayedAction,
    nativeChatSendError,
    fetchSessionTabs,
    getSendCompletionGeneration,
    getTerminalInteractionGeneration,
    getLiveInteractionGeneration,
    handleTerminalTap,
    handleTerminalInput
  } = scope
  // A file opened as a workspace tab has no preview route to pop.
  const [chatFile, setChatFile] = useState<{
    fileId: string
    chatId: string
    retrySequence?: number
  } | null>(null)
  const chat = chatFile && scope.sessionTabs.find((tab) => tab.id === chatFile.chatId)
  const onFile = chatFile && chatFile.fileId === activeSessionTab?.id
  // A failed refresh can leave the optimistic chat visible until the next snapshot.
  const keepReturn =
    chatFile?.retrySequence === undefined
      ? onFile
      : chatFile.retrySequence === scope.tabSwitchSeqRef.current &&
        scope.sessionTabs.some((tab) => tab.id === chatFile.fileId)
  if (chatFile && (!chat || !keepReturn)) {
    setChatFile(null)
  }
  // Returning to a tab keeps all drafts. Only leaving the workspace needs the exit guard.
  const handleBack = () => {
    if (chat && onFile) {
      setChatFile(null)
      scope.switchSessionTab(chat, {
        fallbackTabId: chatFile.fileId,
        onActivationFailed: () => {
          // Retry once, even when the next snapshot has to wait for reconnect.
          if (chatFile.retrySequence === undefined) {
            setChatFile({ ...chatFile, retrySequence: scope.tabSwitchSeqRef.current })
          }
        }
      })
    } else {
      scope.requestLeaveSession()
    }
    return true
  }
  const guardExit =
    Platform.OS !== 'web' ||
    scope.dictationLeaveHold.holdsLeave ||
    scope.getDirtyMarkdownDrafts().length > 0
  useBackClaim(guardExit || (chat && onFile) ? handleBack : null, 'screen-guard')

  const { handleFileTap, handleNativeChatFileTap } = useMobileFileTapHandlers<MobileSessionTab>({
    client,
    hostId,
    worktreeId,
    worktreeName: routeWorktreeName,
    nativeChatSessionId: resolveMobileNativeChatSessionId(activeSessionTab),
    structuredAttachments: activeSessionTab?.type === 'agent-session',
    activeHandleRef,
    terminalCwdRef,
    fetchSessionTabs,
    getSessionTabs: () => sessionTabsRef.current,
    getActiveSessionTabId: () => activeSessionTabIdRef.current,
    getActiveSessionTabType: () => activeSessionTabTypeRef.current,
    switchSessionTab: (tab, fromChatId) => {
      switchSessionTabRef.current?.(tab)
      if (fromChatId) {
        setChatFile({ fileId: tab.id, chatId: fromChatId })
      }
    },
    scheduleDelayedAction,
    reportChatTapFailure: nativeChatSendError.show,
    getSendCompletionGeneration,
    getTerminalInteractionGeneration,
    getLiveInteractionGeneration,
    onUnresolvedTerminalTap: handleTerminalTap,
    onUnresolvedTerminalClick: (handle, bytes) => {
      // Drop deferred click bytes if the TUI exited mouse tracking while the host probe ran.
      if (!isGestureMouseTrackingMode(ptyModesRef.current.get(handle)?.mouseTrackingMode)) {
        return
      }
      void handleTerminalInput(handle, bytes, { click: true })
    }
  })

  useProvideSessionScreenHandlers(hostId, worktreeId, {
    onResumedTerminal: switchTab
  })

  return {
    handleFileTap,
    handleNativeChatFileTap
  }
}

export type MobileSessionFileActionsModel = MobileSessionTerminalInputModel &
  ReturnType<typeof useMobileSessionFileActions>
