import { useCallback, useMemo, type ReactNode } from 'react'
import type { NativeChatDirectiveBotCard } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { MobileMarkdownBotCardContext } from '../../../../components/markdown/blocks/mobile-markdown-bot-card-context'
import {
  MobileBotQuestionAnsweringContext,
  type MobileBotQuestionAnsweringControl
} from '../bot-questions/mobile-bot-question-answering'
import { MobileBotCardSendContext, type MobileBotCardSend } from './mobile-bot-card-host'
import { mobileNativeChatOtherBotCard } from './mobile-native-chat-bot-cards'

/** What a chat's bot cards need of the chat: how they tell its agent something (a card answer on hosts
 *  that take one, else typed), how a reply draws one, and which question the message box answers. */
export function MobileBotCardContexts({
  typed,
  sessionId,
  fontScale,
  answering,
  children
}: MobileBotCardSend & {
  fontScale: number
  answering: MobileBotQuestionAnsweringControl
  children: ReactNode
}): React.JSX.Element {
  const send = useMemo(() => ({ typed, sessionId }), [typed, sessionId])
  const draw = useCallback(
    (card: NativeChatDirectiveBotCard) =>
      mobileNativeChatOtherBotCard(card, { cardId: '', timestamp: null, fallback: '', fontScale }),
    [fontScale]
  )
  return (
    <MobileBotCardSendContext value={send}>
      <MobileBotQuestionAnsweringContext value={answering}>
        <MobileMarkdownBotCardContext value={draw}>{children}</MobileMarkdownBotCardContext>
      </MobileBotQuestionAnsweringContext>
    </MobileBotCardSendContext>
  )
}
