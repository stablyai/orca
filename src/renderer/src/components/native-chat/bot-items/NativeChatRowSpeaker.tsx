// Who a transcript row speaks for, once a bot's chat has two lanes: the bot's face at its left, or the
// person's mark at its right. A row in an item card leaves the face to the card.
import type { ReactNode } from 'react'
import type { NativeChatMessageSlot } from '../conversation/slots/native-chat-transcript-slots'
import type { NativeChatTranscriptRowContext } from '../messages/rows/NativeChatTranscriptRow'
import { NativeChatBotFaceLine } from './NativeChatBotFace'
import { NativeChatOwnerMark } from './NativeChatOwnerMark'

export function NativeChatRowSpeaker({
  slot: { message, drawsMessage, botFace, itemCard },
  context: { namesSpeakers, turnBot },
  children
}: {
  slot: NativeChatMessageSlot
  context: Pick<NativeChatTranscriptRowContext, 'namesSpeakers' | 'turnBot'>
  children: ReactNode
}): ReactNode {
  if (!namesSpeakers || !drawsMessage) {
    return children
  }
  if (message.role === 'user') {
    return message.from || message.asker || message.automationRun ? (
      children
    ) : (
      <NativeChatOwnerMark typist={message.typist}>{children}</NativeChatOwnerMark>
    )
  }
  return botFace === 'row' && !itemCard ? (
    <NativeChatBotFaceLine bot={turnBot}>{children}</NativeChatBotFaceLine>
  ) : (
    children
  )
}
