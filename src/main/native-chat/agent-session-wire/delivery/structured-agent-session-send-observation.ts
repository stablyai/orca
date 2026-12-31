// What a chat's own records say about one send, read for the readers that follow it to its turn's end.
import type { AgentJournalSnapshot } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { pendingStructuredAgentSessionPrompt } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { JournalOperationWindowAnchors } from '../../agent-session-journal/operation-window/journal-domain-operation-window'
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
  /** Its withdrawn card row when withdrawn, preserving body fingerprint and refusal reason. */
  withdrawnCard?: QueuedMessageRow | null
  /** Non-null when the card was withdrawn due to a refusal reason (e.g. conversation changed). */
  withdrawnRefusal: string | null
  /** Current conversation token on the observation snapshot when requested. */
  conversationToken?: string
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
  let row: QueuedMessageRow | null | undefined
  if (!window.sendTurnEvidence) {
    const queued = await reads.queue(
      { kind: 'get', messageId: clientMessageId, facts: { reopenFloor: null } },
      options
    )
    row = queued.kind === 'get' ? queued.card : null
  }
  const {
    snapshot,
    conversationToken,
    card: windowCard
  } = await reads.operationWindow(
    { caller: 'send-wait', ...window, operationIds: [clientMessageId] },
    options
  )
  if (row === undefined) {
    if (windowCard !== undefined) {
      row = windowCard
    } else {
      const queued = await reads.queue(
        { kind: 'get', messageId: clientMessageId, facts: { reopenFloor: null } },
        options
      )
      row = queued.kind === 'get' ? queued.card : null
    }
  }
  const card = row && isUnsettledQueuedMessage(row) ? row : null
  const withdrawnCard = row?.state === 'withdrawn' ? row : null
  const withdrawnRefusal =
    withdrawnCard && withdrawnCard.returnedReason !== null ? withdrawnCard.returnedReason : null
  return {
    card,
    withdrawnCard,
    withdrawnRefusal,
    ...(conversationToken !== undefined ? { conversationToken } : {}),
    journal: snapshot,
    // Only the live agent's actionable prompts count: read from currentWork without rescanning tool history.
    asking: async (turnItemId) => {
      signal?.throwIfAborted()
      const work = await host.currentWork(sessionId, options)
      signal?.throwIfAborted()
      if (work === null) {
        return null
      }
      const prompt = work
        .actionablePrompts()
        .find(
          (item) =>
            item.turnScope?.kind === 'turn' &&
            item.turnScope.turnItemId === turnItemId &&
            pendingStructuredAgentSessionPrompt()(item)
        )
      return !prompt ? null : prompt.body.kind === 'approval' ? 'permission' : 'question'
    }
  }
}
