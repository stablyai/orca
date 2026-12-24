import { useEffect, useLayoutEffect } from 'react'
import {
  settleAgentChatMessageFocus,
  useAgentChatMessageFocusTarget
} from '@/lib/agent-session/open/agent-chat-message-focus-target'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

/** Scrolls to and briefly highlights a message requested by `agent.focus` once this chat is shown
 *  and ready; missing messages degrade gracefully without error. */
export function useNativeChatMessageFocusJump({
  isVisible,
  ready,
  sessionId,
  subagentId,
  startHistoryJump,
  beginNavigation,
  cancelRailJump,
  releaseHistory
}: {
  isVisible: boolean
  ready: boolean
  sessionId: string | null
  subagentId: string | null
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  beginNavigation: () => void
  cancelRailJump: () => void
  releaseHistory: () => void
}): void {
  const focusTarget = useAgentChatMessageFocusTarget((state) =>
    isVisible && ready && subagentId === null && state.target?.sessionId === sessionId
      ? state.target
      : null
  )
  useLayoutEffect(() => {
    if (focusTarget) {
      cancelRailJump()
    }
  }, [cancelRailJump, focusTarget])
  useEffect(() => {
    if (!focusTarget) {
      return
    }
    beginNavigation()
    startHistoryJump({ kind: 'item', id: focusTarget.messageId, highlight: true }, (result) => {
      if (useAgentChatMessageFocusTarget.getState().target !== focusTarget) {
        return
      }
      if (result !== 'landed') {
        releaseHistory()
      }
      settleAgentChatMessageFocus(focusTarget, result === 'landed')
    })
  }, [focusTarget, startHistoryJump, beginNavigation, releaseHistory])
}
