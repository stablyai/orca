// What a chat's own records say about one send, read for the readers that follow it to its turn's end.
import type { AgentJournalSnapshot } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { pendingStructuredAgentSessionPrompt } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { JournalOperationWindowAnchors } from '../../agent-session-journal/journal-domain-operation-window'
import {
  isUnsettledQueuedMessage,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import type { JournalPublication } from '../host/structured-agent-session-conversations'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'

export type StructuredSendObservationHost = Pick<
  StructuredAgentSessionHost,
  'journalReads' | 'currentWork'
>

export type StructuredSendObservation = {
  /** Its unsettled card in the queue now, by the send's own id; null once it left. */
  card: QueuedMessageRow | null
  /** The rows that place the send's turn, not the whole chat. */
  journal: AgentJournalSnapshot
  /** What the live agent is asking the person in that turn now, if anything. */
  asking: (turnItemId: string) => Promise<'question' | 'permission' | null>
}

const commitEvidenceCache = new WeakMap<NonNullable<JournalPublication['commit']>, boolean>()

function commitChangesEvidence(commit: NonNullable<JournalPublication['commit']>): boolean {
  const cached = commitEvidenceCache.get(commit)
  if (cached !== undefined) {
    return cached
  }
  const { publication } = commit
  const changed =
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
  commitEvidenceCache.set(commit, changed)
  return changed
}

/** Output-only commits cannot change the receipt's placement, turn end or outstanding prompt. */
export function structuredSendEvidenceChanged(hint: JournalPublication, epoch: string): boolean {
  const { commit } = hint
  return (
    hint.kind !== 'commit' ||
    hint.cursor?.epoch !== epoch ||
    !commit ||
    commitChangesEvidence(commit)
  )
}

/** Reads the queue card before the journal, so a card handed over between the two reads shows its handoff. */
export async function observeStructuredSend(
  host: StructuredSendObservationHost,
  send: { sessionId: string; clientMessageId: string },
  window: Omit<JournalOperationWindowAnchors, 'operationIds'> = {},
  options?: { signal?: AbortSignal }
): Promise<StructuredSendObservation> {
  const { sessionId, clientMessageId } = send
  const signal = options?.signal
  signal?.throwIfAborted()
  const reads = await host.journalReads(sessionId)
  signal?.throwIfAborted()
  const queued = await reads.queue(
    { kind: 'get', messageId: clientMessageId, facts: { reopenFloor: null } },
    options
  )
  const row = queued.kind === 'get' ? queued.card : null
  const card = row && isUnsettledQueuedMessage(row) ? row : null
  const { snapshot } = await reads.operationWindow(
    { ...window, operationIds: [clientMessageId] },
    options
  )
  return {
    card,
    journal: snapshot,
    // Only the live agent's questions count: one left by an agent that has since stopped gets no answer.
    asking: async (turnItemId) => {
      signal?.throwIfAborted()
      const work = await host.currentWork(sessionId)
      signal?.throwIfAborted()
      // A turn-shape read leaves out the prompt rows, so the question is read when asked.
      const items =
        work === null || !window.turnShape
          ? snapshot.items
          : (
              await reads.operationWindow(
                {
                  ...window,
                  turnShape: false,
                  operationIds: [clientMessageId]
                },
                options
              )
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
