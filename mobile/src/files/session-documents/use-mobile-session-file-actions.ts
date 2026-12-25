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
    switchSessionTab: (tab) => switchSessionTabRef.current?.(tab),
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
