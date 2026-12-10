import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { recomputeOn } from '../../../../hooks/recompute-on'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatComposerReply } from '../../composer/mobile-native-chat-composer-props'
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

const REMEMBERED_REPLIES = 30

function useMobileNativeChatReplyNavigation(
  { surfaceId, sessionId }: MobileNativeChatConversation,
  rows: readonly NativeChatMessage[],
  unavailable: (() => void) | undefined
) {
  const [navigation, setNavigation] =
    useMobileNativeChatConversationState<MobileSessionItemNavigation>({ surfaceId, sessionId })
  const remembered = useMemo(
    () => recomputeOn([surfaceId, sessionId], () => new Map<string, string | null>()),
    [surfaceId, sessionId]
  )
  const latest = useRef({ rows, unavailable })
  useLayoutEffect(() => {
    latest.current = { rows, unavailable }
  }, [rows, unavailable])
  const remember = (text: string, itemId: string): void => {
    const key = text.trimEnd()
    const existing = remembered.get(key)
    remembered.set(key, existing === undefined || existing === itemId ? itemId : null)
    if (remembered.size > REMEMBERED_REPLIES) {
      const oldest = remembered.keys().next().value
      if (oldest !== undefined) {
        remembered.delete(oldest)
      }
    }
  }
  const jump = useCallback(
    (messageId: string, quote: MobileNativeChatReplyQuote) => {
      if (!sessionId) {
        return
      }
      const { rows: history, unavailable: reportMissing } = latest.current
      const rememberedId = remembered.get(quote.text.trimEnd())
      // Older replies may only carry an excerpt. Never guess between matches.
      let itemId = rememberedId
      if (itemId === undefined) {
        const replyIndex = history.findIndex((message) => message.id === messageId)
        const role = quote.author === 'agent' ? 'assistant' : 'user'
        const matches = history
          .slice(0, replyIndex === -1 ? history.length : replyIndex)
          .filter(
            (message) =>
              message.role === role && mobileNativeChatReplyExcerpt(message) === quote.excerpt
          )
        itemId = matches.length === 1 ? matches[0].id : null
      }
      if (!itemId) {
        reportMissing?.()
        return
      }
      const request: MobileSessionItemNavigation = {
        target: { sessionId, itemId },
        complete: (outcome) => {
          setNavigation(null, request)
          if (outcome === 'missing') {
            latest.current.unavailable?.()
          }
        }
      }
      setNavigation(request)
    },
    [remembered, sessionId, setNavigation]
  )
  return { navigation, jump, remember }
}

export function useMobileNativeChatTranscriptJump(
  conversation: MobileNativeChatConversation,
  {
    status,
    ...transcript
  }: Omit<Parameters<typeof useMobileNativeChatItemNavigation>[0], 'ready'> & {
    status: MobileNativeChatStatus
  },
  reply: MobileNativeChatComposerReply | undefined,
  unavailable: (() => void) | undefined
) {
  const { navigation, jump, remember } = useMobileNativeChatReplyNavigation(
    conversation,
    transcript.rows,
    unavailable
  )
  return {
    itemJump: useMobileNativeChatItemNavigation({
      ...transcript,
      navigation: transcript.navigation ?? navigation,
      ready: status === 'ready'
    }),
    jump,
    composer: reply && { ...reply, sent: (text: string) => remember(text, reply.target.messageId) }
  }
}
