import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { NATIVE_CHAT_NOTICE_COPY } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { CompactionUpdate } from '../generated/acp-protocol.generated'

/** A compaction the agent started by itself: the live line while it runs, then its one row. */
export function acpAutoCompactionEvents(
  { compactionId, status, error }: CompactionUpdate,
  turn: string | undefined,
  join: ProviderTimelineJoin | undefined
): ProviderTimelineEvent[] {
  const activity = (text: string | null): ProviderTimelineEvent[] =>
    turn === undefined ? [] : [{ type: 'activity', text, turn }]
  if (status !== 'completed' && status !== 'failed') {
    return activity(status === 'in_progress' ? NATIVE_CHAT_COMPACTING_ACTIVITY : null)
  }
  const failure =
    status === 'failed'
      ? agentSessionFailureFact('compactionFailed', {
          detail: typeof error === 'string' ? providerDiagnostic(error, 'person') : undefined
        })
      : null
  return [
    ...activity(null),
    {
      type: 'item.update',
      item: `auto-compaction:${compactionId}`,
      body: failure
        ? {
            kind: 'status',
            tone: 'error',
            ...agentSessionFailureWords(failure, { surface: 'row' })
          }
        : { kind: 'status', text: NATIVE_CHAT_NOTICE_COPY.compaction, presentation: 'compaction' },
      join
    }
  ]
}
