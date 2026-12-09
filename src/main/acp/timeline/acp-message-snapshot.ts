import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpNamedTextKey } from './acp-turn-messages'

export function acpMessageSnapshot(update: SessionUpdate): ProviderTimelineEvent | null {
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
    type: 'item.update',
    item: acpNamedTextKey(update.messageId, channel),
    body: {
      kind: 'message',
      role: channel,
      blocks: [{ type: 'text', text: update.content.text }],
      state: update._meta?.complete === true ? 'completed' : 'running'
    }
  }
}
