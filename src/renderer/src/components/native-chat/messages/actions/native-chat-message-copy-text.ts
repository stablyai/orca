import { translate } from '@/i18n/i18n'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import type {
  NativeChatMessage,
  NativeChatTextBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-copy-text'
import {
  agentMessageHeading,
  agentMessageShownName
} from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageRowLead, agentMessageRowFallback } from '../rows/agent-message-row-lead'
import { nativeChatStoppedBeforeStartLabel } from '../rows/native-chat-stopped-before-start-row'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatUsageLimitNoticeBlock } from '../../conversation/slots/native-chat-usage-limit-notice-row'
import { usageLimitNoticeCopyText } from '../../usage/native-chat-usage-limit-copy-text'
import { readWholeAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureDetailText } from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import type { NativeChatReplyBot } from '../../composer/reply/native-chat-reply-context'

/** The message the slot drawing `messageId` shows, or null when no row draws it. */
function slotMessage(
  slots: readonly NativeChatTranscriptSlot[],
  messageId: string
): NativeChatMessage | null {
  for (const slot of slots) {
    if (slot.kind !== 'message' || !slot.drawsMessage) {
      continue
    }
    // Item-note clusters and bot-update folds draw each member as its own row.
    const message = (slot.itemNotes ?? slot.updates ?? [slot.message]).find(
      (member) => member.id === messageId
    )
    if (message) {
      return message
    }
  }
  return null
}

/** The copy text of the transcript row drawing `messageId`, or null when no row draws it. */
export function nativeChatSlotCopyText(
  slots: readonly NativeChatTranscriptSlot[],
  messageId: string
): string | null {
  const message = slotMessage(slots, messageId)
  return message ? nativeChatRowCopyText(message) : null
}

/** The automation result note on `message`, when its row draws one. */
function automationResultOf(message: NativeChatMessage) {
  return (
    message.blocks.find(
      (block): block is NativeChatTextBlock =>
        block.type === 'text' && block.automationResult !== undefined
    )?.automationResult ?? null
  )
}

/** The bot a Reply to `messageId` names: the chat's bot, for every row but the owner's own words. */
export function nativeChatSlotReplyBot(
  slots: readonly NativeChatTranscriptSlot[],
  messageId: string,
  bot: NativeChatReplyBot | null
): NativeChatReplyBot | null {
  const message = slotMessage(slots, messageId)
  if (!message || message.role === 'user') {
    return null
  }
  const automationResult = automationResultOf(message)
  // A result quotes the name its note recorded, as its row's inline Reply does: a later rename
  // must not rewrite who the result arrived from. Before the bot catalog resolves this chat's
  // bot, that recorded name is all a Reply to the result can name.
  if (automationResult) {
    return automationResult.botName ? { ...bot, botName: automationResult.botName } : bot
  }
  return bot
}

/** What "Copy message" copies for a row drawing `message`. */
export function nativeChatRowCopyText(message: NativeChatMessage): string {
  // An automation result's block text is only its first line; its row (and Reply) quote the run result.
  const automationResult = automationResultOf(message)
  if (automationResult) {
    const result = withoutNativeChatVisualDirectiveLines(automationResult.result)
    // Whitespace-only, like empty: no words for Reply or Copy to quote.
    return result.trim() ? result : ''
  }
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
