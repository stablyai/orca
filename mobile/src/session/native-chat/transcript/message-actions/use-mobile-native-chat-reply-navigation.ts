import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useMobileNativeChatItemNavigation } from '../viewport/use-mobile-native-chat-item-navigation'
import type { MobileNativeChatStatus } from '../../status/mobile-native-chat-session-status'
import type { MobileSessionItemNavigation } from '../../../mobile-session-item-target'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from '../../conversation/use-mobile-native-chat-conversation-state'
import { findReplySource, type MobileNativeChatReplyQuote } from './mobile-native-chat-reply-source'

export function useMobileNativeChatTranscriptJump(
  conversation: MobileNativeChatConversation,
  {
    status,
    ...transcript
  }: Omit<Parameters<typeof useMobileNativeChatItemNavigation>[0], 'ready' | 'findRow'> & {
    status: MobileNativeChatStatus
  },
  unavailable: (() => void) | undefined
) {
  const { sessionId } = conversation
  const [replyJump, setReplyJump] = useMobileNativeChatConversationState<{
    navigation: MobileSessionItemNavigation
    quote: MobileNativeChatReplyQuote
    sourceMessageId?: string
  }>(conversation)
  const itemNavigation = transcript.navigation
  const itemTarget = itemNavigation?.target
  const [previousItemTarget, setPreviousItemTarget] = useState(itemTarget)
  if (previousItemTarget !== itemTarget) {
    setPreviousItemTarget(itemTarget)
    if (itemTarget && replyJump) {
      setReplyJump(null, replyJump)
    }
  }
  const latestUnavailable = useRef(unavailable)
  useLayoutEffect(() => {
    latestUnavailable.current = unavailable
  }, [unavailable])
  const jump = useCallback(
    (messageId: string, quote: MobileNativeChatReplyQuote, sourceMessageId?: string) => {
      if (!sessionId) {
        return
      }
      const navigation: MobileSessionItemNavigation = {
        target: { sessionId, itemId: messageId },
        complete: (outcome) => {
          setReplyJump(null, request)
          if (outcome === 'missing') {
            latestUnavailable.current?.()
          }
        }
      }
      const request = { navigation, quote, sourceMessageId }
      itemNavigation?.complete('aborted')
      setReplyJump(request)
    },
    [itemNavigation, sessionId, setReplyJump]
  )
  const navigation = replyJump?.navigation ?? itemNavigation
  return {
    abortItemJump: navigation ? () => navigation.complete('aborted') : undefined,
    itemJump: useMobileNativeChatItemNavigation({
      ...transcript,
      navigation,
      findRow: replyJump
        ? (rows, hasMore) =>
            findReplySource(
              rows,
              hasMore,
              replyJump.navigation.target.itemId,
              replyJump.quote,
              replyJump.sourceMessageId
            )
        : undefined,
      ready: status === 'ready'
    }),
    jump
  }
}
