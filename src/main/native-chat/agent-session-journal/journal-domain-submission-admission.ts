import type Database from '../../sqlite/sync-database'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionJournalProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readAgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { claimAgentSessionAttachmentsInTransaction } from '../agent-session-attachments/agent-session-attachment-claims'
import type { JournalWriterOperation } from './journal-writer-command'
import { AgentSessionJournalError, assertJournalFence } from './writing/journal-write-guards'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { selectJournalDomainSubmissionCard } from './journal-domain-submission-consume'
import { writerRetryMarker } from './queued-messages/journal-writer-intent'
import { journalDomainSourcePlacement } from './journal-domain-submission-records'
import type {
  JournalDomainSubmissionCommit,
  JournalDomainSubmissionFacts,
  JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import {
  journalDomainAdmittedPersonal,
  journalDomainQueueRow,
  replaceJournalDomainQueueRow,
  type JournalDomainQueueRow
} from './journal-domain-queue-rows'
import { retainQueueBatchFallback } from './journal-domain-queue-batch'
import {
  journalDomainEditLeaseDeadline,
  retireJournalDomainEditHolds
} from './journal-domain-edit-leases'
import { readJournalDomainTurnScope } from './journal-domain-turn-scope'
import * as pauses from './journal-domain-queue-pauses'
import { appendJournalSqlEvent } from './journal-sql-event-tail'
import { advanceJournalDomainSubmissionRevision } from './journal-domain-submission-revision'
import {
  JOURNAL_DOMAIN_SUBMISSION_COLUMNS,
  journalDomainSubmissionColumns
} from './journal-domain-submission-columns'
import {
  claimJournalConnectorReplies,
  recordJournalConnectorReplies,
  repointJournalConnectorClaim
} from './connector-replies/journal-connector-replies'

/** Accepted input, queue ownership and attachment claims precede provider dispatch atomically. */
export function applyJournalDomainSubmission(
  db: Database.Database,
  stateDirectory: string,
  target: JournalDomainSubmissionTarget,
  operation: Extract<JournalWriterOperation, { kind: 'submission' }>,
  facts: JournalDomainSubmissionFacts,
  savedAt: number,
  batch?: readonly JournalDomainQueueRow[]
): JournalDomainSubmissionCommit<AgentJournalCursor> {
  if (!db.isTransaction) {
    throw new Error('journal submission requires its writer transaction')
  }
  if (facts.identity.sessionId !== target.sessionId) {
    throw new Error('journal submission identity does not match its target')
  }
  const prefix = [target.sessionId, target.epoch] as const
  const head = db
    .prepare(`SELECT last_sequence,highest_fence FROM journal_chat_state
    WHERE session_id=? AND epoch=?`)
    .get(...prefix)
  if (!head) {
    throw new Error('journal submission targets a retired chat epoch')
  }
  const { input } = operation
  assertJournalFence(input.fence, Number(head.highest_fence))
  if (
    db
      .prepare(`SELECT 1 FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
      .get(...prefix, input.clientMessageId)
  ) {
    throw new AgentSessionJournalError(
      'journal_submission_exists',
      `a submission ${input.clientMessageId} is already recorded`
    )
  }
  const selected =
    batch?.[0] ??
    (operation.consume
      ? selectJournalDomainSubmissionCard(db, target, operation, facts, savedAt, stateDirectory)
      : input.queuedMessageId === undefined
        ? null
        : journalDomainQueueRow(db, target, input.queuedMessageId))
  const claims = claimAgentSessionAttachmentsInTransaction(db, {
    stateDirectory,
    sessionId: target.sessionId,
    body: input.body,
    required: input.origin === 'client' && !operation.consume && !batch,
    now: savedAt
  })
  const initial = { epoch: target.epoch, sequence: Number(head.last_sequence) }
  const result: JournalDomainSubmissionCommit<AgentJournalCursor> = {
    cursor: initial,
    value: initial,
    coordinates: [],
    items: [],
    removedItemIds: [],
    receipts: [],
    cards: [],
    inputChanged: true,
    ...(claims.referenced.size ? { referencedUploads: [...claims.referenced] } : {})
  }
  const floor = facts.reopenFloor
  if (floor?.epoch === target.epoch) {
    const sequence = initial.sequence + 1
    // Each standing floor is written with its own cause: a close part waits for the person.
    pauses.writeJournalDomainQueueReopenMark(db, target, sequence, floor.sequence, 'restart')
    if (floor.held) {
      pauses.writeJournalDomainQueueReopenMark(db, target, sequence, floor.held, 'close')
    }
    appendJournalSqlEvent(
      db,
      target,
      sequence,
      savedAt,
      { items: [], submissions: [], cards: [] },
      { fence: input.fence, observedAt: savedAt }
    )
    result.coordinates.push({
      kind: 'queue-reopen',
      cursor: { epoch: target.epoch, sequence },
      fence: input.fence,
      observedAt: savedAt
    })
  }
  const sequence = initial.sequence + result.coordinates.length + 1
  pauses.protectDraftsOnMailRelease(db, target, sequence, facts, input.body.from)
  const cursor = { epoch: target.epoch, sequence }
  const familyId = operation.consume?.messageId ?? input.queuedMessageId
  const options = readAgentSessionExecutionOptions(input.options)
  const submission: AgentJournalSubmission = {
    clientMessageId: input.clientMessageId,
    fence: input.fence,
    payloadFingerprint: input.payloadFingerprint,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: savedAt,
    resolvedAt: null,
    submittedSequence: sequence,
    ...(input.handoverRecorded ? { handoverRecorded: true, acceptedSequence: sequence } : {}),
    ...(familyId !== undefined ? { queuedMessageId: familyId } : {}),
    ...(input.origin !== undefined ? { origin: input.origin } : {}),
    ...(input.usageLimitContinuation
      ? { usageLimitContinuation: input.usageLimitContinuation }
      : {}),
    ...(input.source !== undefined ? { source: { kind: input.source.kind } } : {}),
    ...(options ? { options } : {}),
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {})
  }
  const itemId = agentJournalSubmissionKey(input.clientMessageId)
  const scope = input.handoverRecorded
    ? { kind: 'thread' as const }
    : readJournalDomainTurnScope(db, target, input.body)
  const item: AgentJournalRenderItem = {
    itemId,
    revision: 0,
    sequence,
    observedAt: savedAt,
    body: input.body,
    turnScope: scope
  }
  const ordinal = Number(
    db
      .prepare(`SELECT COALESCE(MAX(ordinal),-1)+1 AS ordinal
    FROM journal_submission_attempts WHERE session_id=? AND epoch=?`)
      .get(...prefix)!.ordinal
  )
  if (familyId !== undefined) {
    db.prepare(`UPDATE journal_submission_attempts SET candidate=0
      WHERE session_id=? AND epoch=? AND admission_family_id=? AND current=1 AND candidate<>0`).run(
      ...prefix,
      familyId
    )
  }
  // A queued card's rows were written with the card; a direct send's are written here. A card's
  // claim moves to the send it was handed over as, and a send again after its claim was released
  // claims again.
  if (familyId === undefined) {
    recordJournalConnectorReplies(db, target, input.clientMessageId, false, input.body)
  } else {
    repointJournalConnectorClaim(db, target, familyId, input.clientMessageId)
    claimJournalConnectorReplies(db, target, input.clientMessageId, input.body)
  }
  const payload = JSON.stringify(submission)
  // A retry inherits its own admission facts, never the workspace's current classification.
  const members = batch && batch.length > 1 ? batch : undefined
  const proof = members ? undefined : (selected ?? facts)
  const targets = members?.map(({ writerTarget }) => writerTarget ?? null)
  advanceJournalDomainSubmissionRevision(db, target, input.clientMessageId, payload)
  db.prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,
    item_id,ordinal,candidate,admitted_personal,payload_json,
    admission_body_json,admission_family_id,facts_json,${JOURNAL_DOMAIN_SUBMISSION_COLUMNS.join(',')})
    VALUES(${Array.from({ length: 14 + JOURNAL_DOMAIN_SUBMISSION_COLUMNS.length }, () => '?').join(',')})`).run(
    ...prefix,
    input.clientMessageId,
    sequence,
    0,
    1,
    itemId,
    ordinal,
    1,
    Number(
      familyId !== undefined
        ? selected !== null && journalDomainAdmittedPersonal(selected.card)
        : input.source?.kind === 'user' || (input.source === undefined && input.origin === 'client')
    ),
    payload,
    JSON.stringify(input.body),
    familyId ?? null,
    JSON.stringify({
      admission: {
        writerTarget: proof?.writerTarget,
        nonBotAtAdmission: proof?.nonBotAtAdmission,
        attachmentEvidence: proof?.attachmentEvidence,
        sourcePlacement: journalDomainSourcePlacement({ ...item, turnScope: { kind: 'thread' } }),
        providerHandle: agentSessionJournalProviderHandle(facts.identity),
        fence: input.fence,
        scope: null,
        origin: input.origin ?? null,
        sourceKind: input.source?.kind ?? null,
        options: input.options ?? null,
        batchMessageIds: members?.map(({ card }) => card.messageId),
        batchWriterTargets: targets?.some(Boolean) ? targets : undefined
      },
      handover: null,
      handoverPlace: null,
      carries: [],
      rejection: null,
      presentationMember: false,
      normalizedHandOff: false,
      ended: false
    }),
    ...journalDomainSubmissionColumns(submission, [])
  )
  const blocked = db
    .prepare(`SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?
    UNION ALL SELECT 1 FROM journal_item_tombstones WHERE session_id=? AND epoch=? AND item_id=? AND revision>=0 LIMIT 1`)
    .get(...prefix, itemId, ...prefix, itemId)
  if (!blocked) {
    result.insertedItemIds = [itemId]
    result.items = writeJournalDomainCurrentItem(db, target, {
      item,
      hidden: false,
      ownerFence: input.fence
    })
  }
  if (members && selected && familyId !== undefined) {
    retainQueueBatchFallback(db, target, input, familyId, selected.card)
  }
  for (const row of batch ?? (selected ? [selected] : [])) {
    const card = {
      ...row.card,
      state: 'dispatched' as const,
      consumedAs: input.clientMessageId,
      holdReason: null,
      returnedReason: null,
      returnedRejection: writerRetryMarker(operation.consume?.botRetry, row.card)
    }
    replaceJournalDomainQueueRow(db, target, row, card)
    result.cards.push(card)
  }
  if (
    result.cards.length &&
    retireJournalDomainEditHolds(
      db,
      target,
      result.cards.map((card) => card.messageId)
    )
  ) {
    result.editDeadline = journalDomainEditLeaseDeadline(db, target, savedAt)
  }
  appendJournalSqlEvent(
    db,
    target,
    sequence,
    savedAt,
    {
      items: result.items.map((written) => ({
        itemId: written.itemId,
        revision: written.revision,
        sequence: written.sequence,
        sequenceIndex: written.sequenceIndex ?? 0
      })),
      submissions: [input.clientMessageId],
      cards: result.cards.map((card) => card.messageId)
    },
    { fence: input.fence, observedAt: savedAt }
  )
  result.cursor = cursor
  result.value = cursor
  result.coordinates.push({
    kind: 'submission',
    cursor,
    fence: input.fence,
    observedAt: savedAt,
    clientMessageId: input.clientMessageId
  })
  return result
}
