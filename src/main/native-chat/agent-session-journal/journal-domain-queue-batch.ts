import type Database from '../../sqlite/sync-database'
import { typedOnAnotherDevice } from '../../bots/bot-typed-in-orca'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { structuralValuesEqual } from '../../../shared/collections/structural-value-equality'
import {
  personTypistOf,
  typistOtherThanViewer
} from '../../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { queuedMessageShowsAsCard } from '../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import {
  queuedCardOptionsSupersededByProviderSwitch,
  type AgentSessionJournalPosition
} from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { SendBody } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { journalDomainHeldMessageIds } from './journal-domain-edit-leases'
import { journalDomainInputEligibility } from './journal-domain-input-eligibility'
import {
  readJournalDomainLiveQueueRows,
  readJournalDomainQueuePauses
} from './journal-domain-queue-reads'
import { JournalSqlScope } from './journal-sql-scope'
import { insertJournalDomainQueueRow } from './journal-domain-queue-rows'
import type { JournalDomainSubmissionTarget } from './journal-domain-submission-records'
import type { JournalSubmissionInput } from './journal-store-contracts'
import type { JournalWriterOperation, JournalWriterTarget } from './journal-writer-command'
import type { JournalWriterHostFacts } from './journal-writer-host-facts'
import {
  queueBatchRevision,
  visibleResumableQueuePause
} from './queued-messages/queued-message-pause'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

function refuseBatch(message: string): never {
  throw new AgentSessionRefusalError(refuseUnclassified('agent_session_operation_invalid', message))
}

const QUEUE_BATCH_CHANGED = 'The queue changed. Check the latest messages and try again.'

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
    body.asker ||
    body.carriedAskers ||
    body.leaveEligible ||
    body.tookOver ||
    body.carriedCards ||
    body.itemOwner ||
    body.memorySource ||
    body.triggeredBy
  )
}

function isQueuedSlashCommand(body: AgentJournalMessageItem): boolean {
  const first = body.blocks.find((block) => block.type === 'text' && block.text.length > 0)
  return body.command !== undefined || (first?.type === 'text' && first.text.startsWith('/'))
}

function batchOptions(card: QueuedMessageRow, switchedAt: AgentSessionJournalPosition | undefined) {
  return queuedCardOptionsSupersededByProviderSwitch(card.queuedAt, switchedAt)
    ? null
    : readAgentSessionExecutionOptions(card.options)
}

function assertBatchCompatible(
  cards: readonly QueuedMessageRow[],
  switchedAt: AgentSessionJournalPosition | undefined
) {
  const options = batchOptions(cards[0]!, switchedAt)
  for (const card of cards) {
    if (card.holdReason !== null) {
      refuseBatch('A queued message is held and must be sent on its own.')
    }
    if (isQueuedSlashCommand(card.body)) {
      refuseBatch('Queued slash commands must be sent on their own.')
    }
    if (hasIndependentDelivery(card)) {
      refuseBatch('A queued message must be delivered separately.')
    }
    if (!structuralValuesEqual(options, batchOptions(card, switchedAt))) {
      refuseBatch('Queued messages use different settings.')
    }
  }
  return options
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
    const typist = typistOtherThanViewer(personTypistOf(body.typedBy), undefined)?.name.replace(
      /[\r\n]+/g,
      ' '
    )
    text.push(
      `${index ? '\n\n---\n\n' : ''}Queued #${index + 1}${typist ? ` (from ${typist})` : ''}\n\n`
    )
    let adjacentText = false
    for (const block of body.blocks) {
      if (block.type === 'text') {
        if (block.text.length > 0) {
          if (adjacentText) {
            text.push('\n')
          }
          text.push(block.text)
          adjacentText = true
        }
      } else {
        flushText()
        blocks.push(block)
        adjacentText = false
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
  if (!parsed.success) {
    refuseBatch('The queued messages exceed the limits for one message.')
  }
  const typedBy =
    cards.find(typedOnAnotherDevice)?.body.typedBy ??
    cards.find(({ body }) => body.typedBy?.by === 'agent')?.body.typedBy
  // The heading labels each author. Retain the restrictive device stamp for authorization.
  return {
    ...parsed.data,
    ...(typedBy
      ? {
          typedBy:
            typedBy.by === 'device'
              ? { by: 'device', deviceId: typedBy.deviceId, own: typedBy.own }
              : typedBy
        }
      : {})
  }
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
  if (facts.send?.handle !== target.ownerToken) {
    refuseBatch(QUEUE_BATCH_CHANGED)
  }
  if (isBotGroupMemberSession(target.sessionId)) {
    refuseBatch('These queued messages must be delivered separately.')
  }
  const live = readJournalDomainLiveQueueRows(db, target)
  const liveCards = live.map(({ card, revision }) => ({ ...card, rowRevision: revision }))
  const pauses = readJournalDomainQueuePauses(db, target, facts.reopenFloor ?? null, live)
  if (batch.revision !== queueBatchRevision(target.epoch, liveCards, pauses)) {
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

  const pause = visibleResumableQueuePause(pauses, liveCards)
  const paused = pause?.reason === 'stopped' || pause?.reason === 'failed'
  const requested = new Set(batch.messageIds)
  const rows = live.filter(({ card }) => {
    const message = {
      body: card.body,
      messageId: card.messageId,
      position: card.position,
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
  const options = assertBatchCompatible(cards, work.record.providerSwitchedAt)
  const body = combinedQueueBody(cards)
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
