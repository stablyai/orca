import { useCallback, useMemo } from 'react'
import { mobileNativeChatOtherBotCard } from './transcript/bot-cards/mobile-native-chat-bot-cards'
import type { NativeChatDirectiveBotCard } from '../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'

/** The view's send path: clears the stale error, jumps to the tail, and answers bot cards. */
export function useMobileNativeChatSendSurface<Args extends unknown[]>({
  send,
  onClearSendError,
  jumpToTail,
  sessionId,
  fontScale
}: {
  send: (...args: Args) => Promise<boolean>
  onClearSendError?: () => void
  jumpToTail: () => void
  sessionId: string | null
  fontScale: number
}) {
  const handleSend = useCallback(
    async (...args: Args): Promise<boolean> => {
      // Retire the previous notice before this action can report a new one.
      onClearSendError?.()
      const accepted = await send(...args)
      if (!accepted) {
        return false
      }
      jumpToTail()
      return true
    },
    [send, onClearSendError, jumpToTail]
  )
  // A bot card's answer: a card answer on hosts that take one, else typed.
  const sendFromCard = useMemo(() => ({ typed: handleSend, sessionId }), [handleSend, sessionId])
  const drawReplyCard = useCallback(
    (card: NativeChatDirectiveBotCard) =>
      mobileNativeChatOtherBotCard(card, {
        cardId: '',
        timestamp: null,
        fallback: '',
        fontScale
      }),
    [fontScale]
  )
  return { handleSend, sendFromCard, drawReplyCard }
}
