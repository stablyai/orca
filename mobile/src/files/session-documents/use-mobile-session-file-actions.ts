import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useContext, useRef, useState } from 'react'
import { Platform } from 'react-native'
import { RouteBesideHostListContext } from '../../navigation/route-shown'
import { useBackClaim, type BackClaim } from '../../navigation/use-back-claim'
import { useMobileFileTapHandlers } from './use-mobile-file-tap-handlers'
import { resolveMobileNativeChatSessionId } from '../../session/native-chat/conversation/mobile-native-chat-eligibility'
import { useProvideSessionScreenHandlers } from '../../session/session-screen-handlers'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { useItemChatReturn } from '../../session/tabs/use-item-chat-return'
import { isGestureMouseTrackingMode } from '../../terminal/session/input-controls/terminal-gesture-input-policy'

export function useMobileSessionFileActions(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'screenLayout'
    | 'connection'
    | 'tabState'
    | 'streams'
    | 'selection'
    | 'liveInput'
    | 'feedback'
    | 'dictationControls'
    | 'nativeChat'
    | 'markdownActions'
    | 'tabReconciliation'
    | 'tabSwitching'
    | 'terminalWebview'
    | 'terminalInput'
  >
) {
  const { hostId, worktreeId, routeWorktreeName } = scope.route
  const { activePanel, setActivePanel } = scope.screenLayout
  const { client } = scope.connection
  const { sessionTabsRef, activeSessionTabIdRef } = scope.tabState
  const { terminalCwdRef, ptyModesRef } = scope.streams
  const { activeHandleRef, activeSessionTab, activeSessionTabTypeRef, switchSessionTabRef } =
    scope.selection
  const { switchTab } = scope.tabSwitching
  const { scheduleDelayedAction } = scope.feedback
  const { nativeChatSendError, getSendCompletionGeneration } = scope.nativeChat
  const { fetchSessionTabs } = scope.tabReconciliation
  const { getTerminalInteractionGeneration, handleTerminalTap } = scope.terminalWebview
  const { getLiveInteractionGeneration } = scope.liveInput
  const { handleTerminalInput } = scope.terminalInput
  // A file opened as a workspace tab has no preview route to pop.
  const [chatFile, setChatFile] = useState<{
    fileId: string
    chatId: string
    retrySequence?: number
  } | null>(null)
  const chat = chatFile && scope.tabState.sessionTabs.find((tab) => tab.id === chatFile.chatId)
  const onFile = chatFile && chatFile.fileId === activeSessionTab?.id
  // A failed refresh can leave the optimistic chat visible until the next snapshot.
  const keepReturn =
    chatFile?.retrySequence === undefined
      ? onFile
      : chatFile.retrySequence === scope.tabState.tabSwitchSeqRef.current &&
        scope.tabState.sessionTabs.some((tab) => tab.id === chatFile.fileId)
  if (chatFile && (!chat || !keepReturn)) {
    setChatFile(null)
  }
  const canReturnToChat = Boolean(chat && onFile)
  const itemReturn = useItemChatReturn(scope, chat && onFile ? chat : null, setChatFile)
  const botDraftBack = useRef<BackClaim>(null)
  const closeActivityItem = (popItem: () => void, leave: () => void) => {
    const drafts = scope.markdownActions.getDirtyMarkdownDrafts()
    if (drafts.length === 0) {
      leave()
      return
    }
    // Uncover the session so its Save changes sheet is visible.
    popItem()
    scope.markdownActions.requestLeaveSession(drafts)
  }
  const handleBack = () => {
    if (chat && onFile) {
      setChatFile(null)
      itemReturn.stepRef.current = { kind: 'pop', tabId: chat.id, at: Date.now() }
      scope.tabSwitching.switchSessionTab(chat, {
        fallbackTabId: chatFile.fileId,
        onActivationFailed: () => {
          // Retry once, even when the next snapshot has to wait for reconnect.
          if (chatFile.retrySequence === undefined) {
            setChatFile({ ...chatFile, retrySequence: scope.tabState.tabSwitchSeqRef.current })
          }
        }
      })
    } else if (botDraftBack.current?.()) {
      return true
    } else if (itemReturn.canReturnToItem) {
      itemReturn.returnToItem()
    } else {
      scope.markdownActions.requestLeaveSession()
    }
    return true
  }
  const guardExit =
    Platform.OS !== 'web' ||
    scope.dictationControls.dictationLeaveHold.holdsLeave ||
    scope.markdownActions.getDirtyMarkdownDrafts().length > 0
  const returns = canReturnToChat || itemReturn.holdsBack
  const leavesHost = useContext(RouteBesideHostListContext) && scope.route.router.canGoBack()
  // Android's Back closes a docked panel first; the header's arrow is for the chat.
  const pressBack = () => {
    if (activePanel === null) {
      return handleBack()
    }
    setActivePanel(null)
    return true
  }
  const claims = guardExit || returns || leavesHost || activePanel !== null
  useBackClaim(claims ? pressBack : null, 'screen-guard')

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
        itemReturn.stepRef.current = { kind: 'push', tabId: tab.id, at: Date.now() }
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
    handleNativeChatFileTap,
    handleBack,
    botDraftBack,
    closeActivityItem,
    canReturnToChat,
    itemReturn
  }
}
