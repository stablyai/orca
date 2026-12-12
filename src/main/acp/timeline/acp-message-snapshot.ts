import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpNamedTextKey } from './acp-turn-messages'

export function acpMessageSnapshot(
  update: SessionUpdate
): Extract<ProviderTimelineEvent, { type: 'text.snapshot' }> | null {
  if (
    (update.sessionUpdate !== 'agent_message_chunk' &&
      update.sessionUpdate !== 'agent_thought_chunk') ||
    !update.messageId ||
    update.content.type !== 'text'
  ) {
    return null
  }
  const channel = update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'assistant'
  return {
    type: 'text.snapshot',
    item: { id: acpNamedTextKey(update.messageId, channel) },
    channel,
    text: update.content.text,
    complete: update._meta?.complete === true
  }
}
