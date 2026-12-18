// A journal submission as the host records one, with the fields a bot-attribution test names.
import type {
  AgentJournalSubmission,
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'

/** The owner's send from Topo, as the journal reads a person's send. */
export const PERSON_SEND = {
  origin: 'client',
  source: { kind: 'user' }
} satisfies Partial<AgentJournalSubmission>
/** Topo's own continue after a restart or a usage limit. */
export const TOPO_SEND = { origin: 'host' } satisfies Partial<AgentJournalSubmission>

export function journalSubmission(
  fields: Pick<AgentJournalSubmission, 'clientMessageId'> & Partial<AgentJournalSubmission>
): AgentJournalSubmission {
  return {
    fence: 1,
    payloadFingerprint: 'f'.repeat(64),
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 1,
    ...fields
  }
}

export function groupTurnSnapshot(
  id: string,
  outcome: 'success' | 'failure' | undefined,
  ...steps: AgentJournalItemBody[]
) {
  const userItemId = `${id}-prompt`
  const bodies: AgentJournalItemBody[] = [
    { kind: 'turn', state: 'completed', turnId: id, userItemId, completedAt: 20, outcome },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the item' }] },
    ...steps
  ]
  const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
    itemId: sequence === 0 ? id : sequence === 1 ? userItemId : `${id}-${sequence}`,
    revision: 1,
    sequence,
    observedAt: 20,
    turnScope: { kind: 'turn', turnItemId: id },
    body
  }))
  return {
    items,
    submissions: [journalSubmission({ clientMessageId: id, providerItemId: userItemId })]
  }
}
