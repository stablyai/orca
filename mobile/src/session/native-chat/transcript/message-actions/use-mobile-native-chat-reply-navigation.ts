import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileNativeChatItemNavigation } from '../viewport/use-mobile-native-chat-item-navigation'
import type { MobileNativeChatStatus } from '../../status/mobile-native-chat-session-status'
import type { MobileSessionItemNavigation } from '../../../mobile-session-item-target'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from '../../conversation/use-mobile-native-chat-conversation-state'
import {
  mobileNativeChatReplyExcerpt,
  type MobileNativeChatReplyQuote
} from './mobile-native-chat-reply-source'

function findReplySource(
  rows: readonly NativeChatMessage[],
  hasMore: boolean | undefined,
  messageId: string,
  quote: MobileNativeChatReplyQuote,
  sourceMessageId: string | undefined
): NativeChatMessage | null | undefined {
  const replyIndex = rows.findIndex((message) => message.id === messageId)
  if (replyIndex === -1 || !quote.excerpt) {
    return null
  }
  const earlier = rows.slice(0, replyIndex)
  if (sourceMessageId) {
    const exact = earlier.find((message) => message.id === sourceMessageId)
    if (exact) {
      return exact
    }
  }
  const role = quote.author === 'agent' ? 'assistant' : 'user'
  const candidates = earlier.filter(
    (message) => message.role === role && mobileNativeChatReplyExcerpt(message) === quote.excerpt
  )
  // The wire excerpt has no identity. An older page could contain a second match.
  return candidates.length > 1 ? null : hasMore ? undefined : candidates[0]
}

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
  return {
    itemJump: useMobileNativeChatItemNavigation({
      ...transcript,
      navigation: replyJump?.navigation ?? itemNavigation,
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
