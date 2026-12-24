import { useEffect, useEffectEvent, useLayoutEffect } from 'react'
import {
  settleAgentChatMessageFocus,
  useAgentChatMessageFocusTarget
} from '@/lib/agent-session/open/agent-chat-message-focus-target'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

/** Scrolls to and briefly highlights a message requested by `agent.focus` once this chat is shown
 *  and ready; resolves only from actual viewport landing and aborts its jump if the request expires. */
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
  ) => () => boolean
  beginNavigation: () => void
  cancelRailJump: () => void
  releaseHistory: () => void
}): void {
  const focusTarget = useAgentChatMessageFocusTarget((state) =>
    isVisible && ready && subagentId === null && state.target?.sessionId === sessionId
      ? state.target
      : null
  )
  const cancelPriorRailJump = useEffectEvent(() => cancelRailJump())
  const startNavigation = useEffectEvent(() => beginNavigation())
  const runHistoryJump = useEffectEvent(
    (
      target: NativeChatHistoryJumpTarget,
      settled?: (result: HistoryJumpResult) => void
    ): (() => boolean) => startHistoryJump(target, settled)
  )
  const releaseHistoryHold = useEffectEvent((ownerSessionId: string) => {
    if (sessionId === ownerSessionId) {
      releaseHistory()
    }
  })

  useLayoutEffect(() => {
    if (focusTarget) {
      cancelPriorRailJump()
    }
  }, [focusTarget])

  useEffect(() => {
    if (!focusTarget || focusTarget.signal.aborted) {
      return
    }
    const ownerSessionId = focusTarget.sessionId
    let finished = false
    let cancelHistory: () => boolean = () => false
    let cancelRail: (() => boolean) | null = null

    const complete = (landed: boolean, shouldReleaseHistory: boolean): void => {
      if (finished) {
        return
      }
      finished = true
      focusTarget.signal.removeEventListener('abort', onExpiredOrCancelled)
      if (!landed && shouldReleaseHistory) {
        releaseHistoryHold(ownerSessionId)
      }
      settleAgentChatMessageFocus(focusTarget, landed)
    }

    const cancelOwnedNavigation = (): boolean => {
      const abortedHistory = cancelHistory()
      const abortedRail = cancelRail?.() ?? false
      return abortedHistory || abortedRail
    }

    const onExpiredOrCancelled = (): void => {
      if (finished) {
        return
      }
      finished = true
      if (cancelOwnedNavigation()) {
        releaseHistoryHold(ownerSessionId)
      }
    }

    focusTarget.signal.addEventListener('abort', onExpiredOrCancelled, { once: true })
    startNavigation()
    cancelHistory = runHistoryJump(
      {
        kind: 'item',
        id: focusTarget.messageId,
        highlight: true,
        requireDrawnMessage: true,
        onLanding: (landed, reason) => complete(landed, reason !== 'superseded'),
        onRailJump: (cancel) => {
          cancelRail = cancel
        }
      },
      (result) => {
        if (result !== 'landed') {
          complete(false, result !== 'aborted')
        }
      }
    )

    return () => {
      focusTarget.signal.removeEventListener('abort', onExpiredOrCancelled)
      if (!finished) {
        finished = true
        cancelOwnedNavigation()
        releaseHistoryHold(ownerSessionId)
        settleAgentChatMessageFocus(focusTarget, false)
      }
    }
  }, [focusTarget])
}
