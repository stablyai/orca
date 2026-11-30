// What a chat's own records say about one send, read for the readers that follow it to its turn's end.
import type { AgentJournalSnapshot } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionQueuedMessage } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { pendingStructuredAgentSessionPrompt } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { JournalOperationWindowAnchors } from '../../agent-session-journal/journal-domain-operation-window'
import type { JournalPublication } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'

export type StructuredSendObservationHost = Pick<
  StructuredAgentSessionHost,
  'history' | 'journalReads' | 'currentWork'
>

export type StructuredSendObservation = {
  /** Its card in the queue now, by the send's own id; null once it left, undefined when the
   *  queue could not be read. */
  card: AgentSessionQueuedMessage | null | undefined
  /** The rows that place the send's turn, not the whole chat. */
  journal: AgentJournalSnapshot
  /** What the live agent is asking the person in that turn now, if anything. */
  asking: (turnItemId: string) => Promise<'question' | 'permission' | null>
}

/** Output-only commits cannot change the receipt's placement, turn end or outstanding prompt. */
export function structuredSendEvidenceChanged(hint: JournalPublication, epoch: string): boolean {
  const { commit } = hint
  const publication = commit?.publication
  return (
    hint.kind !== 'commit' ||
    hint.cursor?.epoch !== epoch ||
    !commit ||
    !publication ||
    commit.inputChanged ||
    Boolean(publication.removedItemIds?.length) ||
    publication.items.some(({ body }) =>
      body.kind === 'message'
        ? body.role === 'user'
        : body.kind === 'approval' ||
          body.kind === 'question' ||
          readAgentJournalTurn(body) !== null
    )
  )
}

/** Reads the queue before the journal, so a card handed over between the two reads shows its handoff. */
export async function observeStructuredSend(
  host: StructuredSendObservationHost,
  send: { sessionId: string; clientMessageId: string },
  window: Omit<JournalOperationWindowAnchors, 'operationIds'> = {}
): Promise<StructuredSendObservation> {
  const { sessionId, clientMessageId } = send
  const history = await host.history({ sessionId, direction: 'tail' })
  const card = history.ok
    ? (history.page.queuedMessages?.find((entry) => entry.messageId === clientMessageId) ?? null)
    : undefined
  const reads = await host.journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({ ...window, operationIds: [clientMessageId] })
  return {
    card,
    journal: snapshot,
    // Only the live agent's questions count: one left by an agent that has since stopped gets no answer.
    asking: async (turnItemId) => {
      const work = await host.currentWork(sessionId)
      // A turn-shape read leaves out the prompt rows, so the question is read when asked.
      const items =
        work === null || !window.turnShape
          ? snapshot.items
          : (
              await reads.operationWindow({
                ...window,
                turnShape: false,
                operationIds: [clientMessageId]
              })
            ).snapshot.items
      const prompt =
        work === null
          ? undefined
          : items.find(
              (item) =>
                item.turnScope?.kind === 'turn' &&
                item.turnScope.turnItemId === turnItemId &&
                pendingStructuredAgentSessionPrompt(work.scope)(item)
            )
      return !prompt ? null : prompt.body.kind === 'approval' ? 'permission' : 'question'
    }
  }
}
