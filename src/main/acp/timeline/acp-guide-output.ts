import { ACP_ANONYMOUS_TEXT_STREAM } from './acp-turn-messages'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpTimelineTranslator } from './acp-timeline-translator'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { isAcpSubstantiveUpdate } from './acp-session-update'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
export function routeGuide(
  guide: NonNullable<AcpTimelineTranslator['guide']>,
  update: SessionUpdate,
  translator: AcpTimelineTranslator,
  turn: string | undefined,
  dialect: AcpDialect
): ProviderTimelineEvent[] | undefined {
  if (
    update.sessionUpdate === 'agent_message_chunk' &&
    update.content.type === 'text' &&
    update.content.text === guide.preview
  ) {
    const closed = translator.ownership.messages.closeOpen(turn)
    const join = { thread: translator.providerSessionId, ...(turn ? { turn } : {}) }
    return [
      {
        type: 'text.close',
        item: closed ? { id: closed } : { stream: ACP_ANONYMOUS_TEXT_STREAM },
        join
      },
      {
        type: 'text.delta',
        channel: 'assistant',
        item: { id: `guide-notice:${guide.id}` },
        text: update.content.text,
        join
      }
    ]
  }
  if (guide.fallback) {
    if (
      update.sessionUpdate === 'tool_call_update' &&
      !translator.ownership.tools.guideOwns(update.toolCallId)
    ) {
      return []
    }
    if (isAcpSubstantiveUpdate(update, dialect)) {
      guide.open()
    }
  }
  return undefined
}
