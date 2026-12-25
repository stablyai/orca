import { useCallback } from 'react'
import type { NativeChatHistoryJumpTarget, HistoryJumpResult } from './use-native-chat-history-jump'
import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

export function useNativeChatNavigationActions({
  beginNavigation,
  readerLeavesEnd,
  startHistoryJump,
  returnToLive,
  scrollToBottom,
  issue,
  nextRequestId
}: {
  beginNavigation: () => void
  readerLeavesEnd: () => void
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  returnToLive?: () => void
  scrollToBottom: () => void
  issue: NativeChatNavigationRequest['issue']
  nextRequestId: () => number
}) {
  const revealItem = useCallback(
    (id: string, onFailed?: () => void) => {
      beginNavigation()
      readerLeavesEnd()
      startHistoryJump({ kind: 'item', id, budget: { pages: 0 }, unfold: true }, (result) => {
        if (result !== 'landed') {
          onFailed?.()
        }
      })
    },
    [beginNavigation, readerLeavesEnd, startHistoryJump]
  )
  const jumpToLatest = useCallback(() => {
    returnToLive?.()
    beginNavigation()
    scrollToBottom()
  }, [beginNavigation, returnToLive, scrollToBottom])
  const jumpToMessage = useCallback(
    (messageId: string) => {
      beginNavigation()
      readerLeavesEnd()
      issue({ kind: 'rail', messageId, requestId: nextRequestId() })
    },
    [beginNavigation, issue, nextRequestId, readerLeavesEnd]
  )
  return { revealItem, jumpToLatest, jumpToMessage }
}
