import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'

/** Returns to the queue, paused, each card given to a cut turn that its agent proves it never read. */
export async function returnUnreadStructuredAgentSessionSends(
  adapter: StructuredAgentSessionAdapter | undefined,
  record: AgentSessionConversationView,
  journal: AgentSessionJournal
): Promise<void> {
  if (!adapter?.goneRunNeverRead) {
    return
  }
  const fence = record.currentFence
  const unclear = await journal.reads.input({ kind: 'recovered-unknown-ids' })
  for (const id of unclear.ids) {
    const send = await journal.reads.submission(id)
    // An older fence's doubt is from before the chat went on; a send without a card has none to return.
    if (send?.fence !== fence || send.queuedMessageId === undefined) {
      continue
    }
    const scope = (await journal.reads.item(agentJournalSubmissionKey(id)))?.turnScope
    const turnItem = scope?.kind === 'turn' ? await journal.reads.item(scope.turnItemId) : null
    const turn = readAgentJournalTurn(turnItem?.body)
    // Only a run proven ended interrupts its turn; any other may still be reading.
    if (
      turn?.state === 'interrupted' &&
      (await adapter.goneRunNeverRead(record, turn.userItemId, id))
    ) {
      // First, and as a close: a restart's own pause is lifted when the cut turn is continued.
      await journal.appendQueueReopen(fence, 'close')
      const fact = agentSessionFailureFact('hostRestarted', { neverReachedAgent: true })
      const rejection = agentSessionFailureWords(fact, { surface: 'rejection' })
      await journal.resolveDispatch({ clientMessageId: id, fence, state: 'rejected', ...rejection })
    }
  }
}
