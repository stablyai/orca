import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { agentMessageTranscriptText } from '../../../../../../src/shared/agent-session/view/messages/agent-message-display-text'
import { translate } from '../../../../i18n/mobile-i18n'
import { nativeChatMessageCopyText } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'

export function mobileNativeChatDisplayCopyText(message: NativeChatMessage): string {
  return message.role === 'user' && message.from
    ? agentMessageTranscriptText(message.blocks, message.from, message.shortened)
    : nativeChatMessageCopyText(message, {
        nothingToReport: translate('bots.chat.nothingToReport', 'Nothing to report')
      })
}
