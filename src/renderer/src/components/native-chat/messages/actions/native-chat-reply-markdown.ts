import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'

export function nativeChatReplyMarkdown(reply: NativeChatMessage): string {
  return reply.shortened ? '' : deriveNativeChatRowContent(reply.blocks).markdown
}
