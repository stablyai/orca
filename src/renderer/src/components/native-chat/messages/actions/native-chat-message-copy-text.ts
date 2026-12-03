import { translate } from '@/i18n/i18n'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-copy-text'
import {
  agentMessageHeading,
  agentMessageShownName
} from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageRowLead, agentMessageRowFallback } from '../rows/agent-message-row-lead'
import { nativeChatStoppedBeforeStartLabel } from '../rows/native-chat-stopped-before-start-row'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { localChatMessageAttachments } from './native-chat-message-clipboard'
import type { ClipboardChatMessage } from '../../../../../../shared/clipboard/clipboard-paste-content'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { nativeChatUsageLimitNoticeBlock } from '../../conversation/slots/native-chat-usage-limit-notice-row'
import { usageLimitNoticeCopyText } from '../../usage/native-chat-usage-limit-copy-text'
import { readWholeAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureDetailText } from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'

/** The copy payload of the transcript row drawing `messageId`, or null when no row draws it. */
export function nativeChatSlotCopyText(
  slots: readonly NativeChatTranscriptSlot[],
  messageId: string
): string | null
export function nativeChatSlotCopyText(
  slots: readonly NativeChatTranscriptSlot[],
  messageId: string,
  context: RuntimeFileOperationArgs | null | undefined
): string | ClipboardChatMessage | null
export function nativeChatSlotCopyText(
  slots: readonly NativeChatTranscriptSlot[],
  messageId: string,
  context?: RuntimeFileOperationArgs | null
): string | ClipboardChatMessage | null {
  const slot = slots.find((entry) => entry.kind === 'message' && entry.message.id === messageId)
  if (slot?.kind !== 'message' || !slot.drawsMessage) {
    return null
  }
  const text = nativeChatRowCopyText(slot.message)
  return localChatMessageAttachments(slot.message, text, context) ?? text
}

/** What "Copy message" copies for a row drawing `message`. */
export function nativeChatRowCopyText(message: NativeChatMessage): string {
  const usageLimit = nativeChatUsageLimitNoticeBlock(message)
  if (usageLimit) {
    // The notice row's own words: its sentence, the detail it shows and its provider frame.
    const detail = agentSessionFailureDetailText(
      readWholeAgentSessionFailureFact(usageLimit.failure)
    )?.trim()
    return usageLimitNoticeCopyText(
      usageLimit,
      usageLimit.text,
      detail && detail !== usageLimit.text.trim() ? detail : undefined,
      translate
    )
  }
  if (!message.from || !(message.role === 'user' || message.agentStart)) {
    return nativeChatMessageCopyText(message, nativeChatStoppedBeforeStartLabel())
  }
  const text = agentMessageTranscriptText(message.blocks, message.from, message.shortened)
  const items = message.agentStartItems ?? []
  if (items.length === 0) {
    return text
  }
  // A start joined to its item link copies what its row says: "Started <worker> for <item>".
  const heading = agentMessageHeading(message.from, message)
  const worker = agentMessageShownName(message.from.senders[0]) ?? agentMessageRowFallback(heading)
  const row = [
    agentMessageRowLead(heading),
    worker,
    translate('components.native-chat.agentMessage.row.forItems', 'for'),
    items.map((item) => item.title).join(', ')
  ].join(' ')
  return text ? `${row}\n\n${text}` : row
}
