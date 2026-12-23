import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import {
  voiceCallTurnReplies,
  type VoiceCallTurnSent
} from '../../../../../src/shared/speech/voice-call/voice-call-turn-replies'

export type MobileVoiceCallReply = {
  /** The last reply row, which shows Stop while the reply is read. */
  id: string
  markdown: string
  /** A newer message reached the agent, so this reply can't grow. */
  closed: boolean
}

export function voiceCallReply(
  messages: readonly NativeChatMessage[],
  turn: VoiceCallTurnSent
): MobileVoiceCallReply | null {
  const answer = voiceCallTurnReplies(messages, turn)
  return (
    answer && {
      id: answer.replies.at(-1)!.id,
      markdown: answer.replies
        .map((message) => nativeChatMessageCopyText(message))
        .filter(Boolean)
        .join('\n\n'),
      closed: answer.closed
    }
  )
}
