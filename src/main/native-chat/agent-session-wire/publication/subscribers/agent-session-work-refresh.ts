import type { AgentSessionTurnActivity } from '../../../../../shared/agent-session/agent-session-wire'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import {
  agentSessionPublishedWorkFields,
  type AgentSessionPublishedWork
} from '../../observations/agent-session-published-work'
import type { SubscriberDeliveryPort } from './agent-session-subscriber-catch-up'
import type { Subscriber } from './agent-session-subscribe-input'

export async function refreshPublishedWork(
  port: Pick<SubscriberDeliveryPort, 'emit' | 'isActive'>,
  subscriber: Subscriber,
  journal: AgentSessionJournal,
  work: AgentSessionPublishedWork | undefined,
  shared: { hostNow: number; activity?: AgentSessionTurnActivity | null }
): Promise<void> {
  if (!work || !port.isActive(subscriber)) {
    return
  }
  const view = work.workViewKey()
  const fields = agentSessionPublishedWorkFields(journal, work)
  await port.emit(
    subscriber,
    {
      type: 'batch',
      sessionId: subscriber.sessionId,
      batch: emptyAgentSessionBatch(subscriber.cursor),
      fence: subscriber.fence,
      ...fields,
      ...shared
    },
    { currentWork: work, journal }
  )
  if (port.isActive(subscriber)) {
    subscriber.workView = view
  }
}
