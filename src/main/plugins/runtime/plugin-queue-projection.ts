import { queuedMessageCardContent } from '../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { stripNativeChatAttachmentTokens } from '../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import type { PluginHostResult } from '../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_QUEUE_LIST_LIMIT,
  PLUGIN_QUEUE_TEXT_LIMIT
} from '../../../shared/plugins/workers/plugin-host-api-chat-queue'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { QueuedMessageRow } from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'

type QueueSnapshot = PluginHostResult<'chat.queue.list'>

export function projectPluginQueue(cards: readonly QueuedMessageRow[]): QueueSnapshot {
  const messages: QueueSnapshot['messages'] = []
  let totalCount = 0
  for (const card of cards) {
    const { typedBy } = card.body
    if (
      card.state !== 'waiting' ||
      card.body.role !== 'user' ||
      card.unattended ||
      card.body.from !== undefined ||
      card.body.origin ||
      card.body.itemOwner ||
      card.body.command?.idle ||
      (typedBy && 'deviceId' in typedBy && typedBy.own !== true)
    ) {
      continue
    }
    totalCount++
    if (messages.length === PLUGIN_QUEUE_LIST_LIMIT) {
      continue
    }
    const full = stripNativeChatAttachmentTokens(
      queuedMessageCardContent(card.body, undefined).text
    )
    const text = sliceAtCodeUnitLimit(full, PLUGIN_QUEUE_TEXT_LIMIT)
    messages.push({
      messageId: card.messageId,
      text,
      enqueuedAt: card.enqueuedAt ?? null,
      textTruncated: text.length < full.length
    })
  }
  return { messages, totalCount, truncated: totalCount > messages.length }
}
