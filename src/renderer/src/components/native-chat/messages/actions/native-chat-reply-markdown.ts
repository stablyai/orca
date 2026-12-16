import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'

export function nativeChatReplyMarkdown(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  reply: NativeChatMessage,
  turnKey: string | undefined
): string {
  if (turnKey === undefined) {
    return deriveNativeChatRowContent(reply.blocks).markdown
  }
  return messages
    .flatMap((message, index) =>
      turnKeys[index] === turnKey &&
      message.role === 'assistant' &&
      message.mergedInto === undefined
        ? [deriveNativeChatRowContent(message.blocks).markdown]
        : []
    )
    .filter(Boolean)
    .join('\n\n')
}
