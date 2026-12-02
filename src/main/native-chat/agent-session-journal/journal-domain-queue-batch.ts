import type Database from '../../sqlite/sync-database'
import { structuralValuesEqual } from '../../../shared/collections/structural-value-equality'
import { otherPersonTypistOf } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { queuedMessageShowsAsCard } from '../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { SendBody } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { journalDomainHeldMessageIds } from './journal-domain-edit-leases'
import { journalDomainInputEligibility } from './journal-domain-input-eligibility'
import {
  readJournalDomainLiveQueueRows,
  readJournalDomainQueueHead,
  readJournalDomainQueuePauses
} from './journal-domain-queue-reads'
import { JournalSqlScope } from './journal-sql-scope'
import { insertJournalDomainQueueRow } from './journal-domain-queue-rows'
import type { JournalDomainSubmissionTarget } from './journal-domain-submission-records'
import type { JournalSubmissionInput } from './journal-store-contracts'
import type { JournalWriterOperation, JournalWriterTarget } from './journal-writer-command'
import type { JournalWriterHostFacts } from './journal-writer-host-facts'
import { visibleResumableQueuePause } from './queued-messages/queued-message-pause'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

function refuseBatch(message: string): never {
  throw new AgentSessionRefusalError(refuseUnclassified('agent_session_operation_invalid', message))
}

export const QUEUE_BATCH_CHANGED = 'The queue changed. Check the latest messages and try again.'

/** Older hosts can return one card. Keep the complete prompt available to their settlement path. */
export function retainQueueBatchFallback(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  input: JournalSubmissionInput,
  familyId: string,
  first: QueuedMessageRow
): void {
  insertJournalDomainQueueRow(db, target, {
    ...first,
    messageId: familyId,
    body: input.body,
    fingerprint: input.payloadFingerprint,
    state: 'dispatched',
    consumedAs: input.clientMessageId,
    recovers: input.clientMessageId,
    deliveryMode: 'queue'
  })
}

function hasIndependentDelivery({ body, unattended, recovers }: QueuedMessageRow): boolean {
  return Boolean(
    unattended ||
    recovers ||
    body.from ||
    body.origin ||
    body.sentAs ||
    body.automationRun ||
    body.connectorDelivery ||
    body.connectorClaim ||
    body.connectorConversation ||
    body.carriedCards ||
    body.itemOwner ||
    body.memorySource ||
    body.triggeredBy
  )
}

function isQueuedSlashCommand(body: AgentJournalMessageItem): boolean {
  const first = body.blocks[0]
  const slash = first?.type === 'text' ? /^\/([\w-]+)(?:\s|$)/.exec(first.text)?.[1] : undefined
  return (
    body.command !== undefined ||
    (slash !== undefined && !body.skills?.some((skill) => skill.name === slash))
  )
}

function queuedBatchCompatibility(cards: readonly QueuedMessageRow[]): string | null {
  const options = readAgentSessionExecutionOptions(cards[0]?.options)
  for (const card of cards) {
    if (card.holdReason !== null) {
      return 'A queued message is held and must be sent on its own.'
    }
    if (isQueuedSlashCommand(card.body)) {
      return 'Queued slash commands must be sent on their own.'
    }
    if (hasIndependentDelivery(card)) {
      return 'A queued message must be delivered separately.'
    }
    if (!structuralValuesEqual(options, readAgentSessionExecutionOptions(card.options))) {
      return 'Queued messages use different settings.'
    }
  }
  return null
}

function combinedQueueBody(cards: readonly QueuedMessageRow[]): AgentJournalMessageItem {
  const blocks: AgentJournalMessageItem['blocks'] = []
  const skills: NonNullable<AgentJournalMessageItem['skills']> = []
  let text: string[] = []
  const flushText = () => {
    if (text.length) {
      blocks.push({ type: 'text', text: text.join('') })
      text = []
    }
  }
  for (const [index, { body }] of cards.entries()) {
    const typist = otherPersonTypistOf(body.typedBy)?.name.replace(/[\r\n]+/g, ' ')
    text.push(
      `${index ? '\n\n---\n\n' : ''}Queued #${index + 1}${typist ? ` (from ${typist})` : ''}\n\n`
    )
    for (const block of body.blocks) {
      if (block.type === 'text') {
        text.push(block.text)
      } else {
        flushText()
        blocks.push(block)
      }
    }
    if (body.skills) {
      skills.push(...body.skills)
    }
  }
  flushText()
  const parsed = SendBody.safeParse({
    kind: 'message',
    role: 'user',
    blocks,
    ...(skills.length ? { skills } : {})
  })
  return parsed.success
    ? parsed.data
    : refuseBatch('The queued messages exceed the limits for one message.')
}

/** The displayed batch and current-work check share the submission transaction. */
export function admitJournalQueueBatch(
  db: Database.Database,
  target: JournalWriterTarget,
  operation: Extract<JournalWriterOperation, { kind: 'queue-batch' }>,
  facts: JournalWriterHostFacts,
  savedAt: number
) {
  const { batch, clientMessageId, fence } = operation
  const { queueRevision } = readJournalDomainQueueHead(db, target)
  if (
    facts.send?.handle !== target.ownerToken ||
    batch.revision !== `${target.epoch}:${queueRevision}`
  ) {
    refuseBatch(QUEUE_BATCH_CHANGED)
  }
  const work = journalDomainInputEligibility(
    new JournalSqlScope(db, target.sessionId, target.epoch),
    facts.send
  )
  if (work.blocked || !work.record || work.record.pendingProviderSwitch) {
    refuseBatch('Wait for the conversation to be ready before sending the queue.')
  }
  if (work.prompts.length) {
    refuseBatch('Answer the pending request before sending the queue.')
  }
  if (work.work.working() || work.activeTurnId || work.pending || work.handover.length) {
    refuseBatch('Wait for the agent to finish before sending the queue.')
  }

  const live = readJournalDomainLiveQueueRows(db, target)
  const pauses = readJournalDomainQueuePauses(db, target, facts.reopenFloor ?? null, live)
  const pause = visibleResumableQueuePause(
    pauses,
    live.map(({ card }) => card)
  )
  const paused = pause?.reason === 'stopped' || pause?.reason === 'failed'
  const requested = new Set(batch.messageIds)
  const rows = live.filter(({ card }) => {
    const message = {
      body: card.body,
      state: card.state === 'returned' ? ('returned' as const) : ('waiting' as const),
      ...(card.holdReason !== null && card.state === 'waiting' ? { paused: true as const } : {})
    }
    // Waiting mail is normally drawn in the transcript. If a client shows it as a card,
    // keep that member in the compatibility check so the entire request is refused.
    return (
      queuedMessageShowsAsCard(message, paused) &&
      (!queuedMessageIsWaitingAgentMail(message) || requested.has(card.messageId))
    )
  })
  if (
    rows.length < 2 ||
    rows.length !== batch.messageIds.length ||
    rows.some(({ card }, index) => card.messageId !== batch.messageIds[index])
  ) {
    refuseBatch(QUEUE_BATCH_CHANGED)
  }
  if (journalDomainHeldMessageIds(db, target, savedAt).length) {
    refuseBatch('Finish editing the queued message before sending the queue.')
  }
  const cards = rows.map(({ card }) => card)
  const incompatible = queuedBatchCompatibility(cards)
  if (incompatible) {
    refuseBatch(incompatible)
  }
  const body = combinedQueueBody(cards)
  const options = readAgentSessionExecutionOptions(cards[0]!.options)
  const input: JournalSubmissionInput = {
    clientMessageId,
    fence,
    origin: 'client',
    handoverRecorded: true,
    queuedMessageId: `queue-batch:${clientMessageId}`,
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
    ...(options ? { options } : {})
  }
  return { input, rows }
}
