import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatBotNoteAskedItems } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

export function botQuestionMessage(
  conversation: readonly NativeChatMessage[],
  itemUid: string,
  questionId: string
): NativeChatMessage | undefined {
  return conversation.find((message) => {
    const note = message.botItemNote
    return (
      note?.by === 'bot' &&
      nativeChatBotNoteAskedItems(note).some(
        (ask) => ask.uid === itemUid && ask.questionId === questionId
      )
    )
  })
}
