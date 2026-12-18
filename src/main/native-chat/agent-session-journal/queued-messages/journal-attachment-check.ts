import { isDeepStrictEqual } from 'node:util'
import type Database from '../../../sqlite/sync-database'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AttachmentEvidence } from '../../agent-session-attachments/agent-session-attachment-evidence'
import {
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot
} from '../../agent-session-attachments/agent-session-attachment-references'
import { journalContextEpoch } from '../context-epochs/journal-context-epoch'
import {
  isWriterConflictCard,
  refuseAttachmentRetry,
  writerRetryRevision
} from './journal-writer-intent'
import { journalDomainQueueRow, type JournalDomainQueueRow } from '../journal-domain-queue-rows'
import {
  readJournalDomainSubmissionAttempt,
  type JournalDomainSubmissionTarget
} from '../journal-domain-submission-records'
import { assertBotWriterRetry } from './journal-bot-writer-retry'
import type { JournalReopenFloor } from './queued-message-pause-marks'

export type AttachmentLookup = { messageId: string } & (
  | { mode: 'edit' }
  | { mode: 'retry'; identity: AgentSessionJournalIdentity; fence: number; now: number }
  | { mode: 'handover'; submissionId: string }
)

export type AttachmentSnapshot = ReturnType<typeof snapshot>
export type AttachmentEdit = { expected: AttachmentSnapshot; replacement?: AttachmentEvidence }

function snapshot(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  row: JournalDomainQueueRow
) {
  const head = db
    .prepare(`SELECT context_boundary,queue_revision,submissions_revision,highest_fence
    FROM journal_chat_state WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)
  if (!head) {
    refuseAttachmentRetry()
  }
  return {
    sessionId: target.sessionId,
    epoch: target.epoch,
    fence: Number(head.highest_fence),
    contextEpoch: journalContextEpoch(target.epoch, Number(head.context_boundary)),
    queueRevision: Number(head.queue_revision),
    submissionsRevision: Number(head.submissions_revision),
    revision: row.revision,
    writerTarget: row.writerTarget,
    retryRevision: writerRetryRevision(target, row.card, row.revision, Number(head.queue_revision)),
    messageId: row.card.messageId,
    position: row.card.position,
    fingerprint: row.card.fingerprint,
    evidence: row.attachmentEvidence
  }
}

export function readAttachmentCheck(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  query: AttachmentLookup,
  reopenFloor: JournalReopenFloor | null
) {
  const row = journalDomainQueueRow(db, target, query.messageId)
  if (!row) {
    return null
  }
  if (query.mode === 'retry') {
    if (!isWriterConflictCard(row.card)) {
      refuseAttachmentRetry()
    }
    const { originalRevision } = assertBotWriterRetry(
      db,
      target,
      row,
      { identity: query.identity, reopenFloor },
      { fence: query.fence },
      query.now
    )
    return {
      card: row.card,
      expected: snapshot(db, target, row),
      requiresRevision: row.revision !== originalRevision
    }
  }
  if (query.mode === 'handover') {
    if (row.card.returnedRejection?.kind !== 'conversationOpenElsewhere') {
      return null
    }
    const attempt = readJournalDomainSubmissionAttempt(db, target, query.submissionId, false)
    if (
      row.card.state !== 'dispatched' ||
      row.card.consumedAs !== query.submissionId ||
      !attempt ||
      attempt.admission.familyId !== query.messageId ||
      attempt.admission.writerTarget !== row.writerTarget ||
      attempt.submission.payloadFingerprint !== row.card.fingerprint ||
      !isDeepStrictEqual(attempt.admission.attachmentEvidence, row.attachmentEvidence)
    ) {
      refuseAttachmentRetry()
    }
  }
  return { card: row.card, expected: snapshot(db, target, row) }
}

export function checkAttachmentEdit(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  row: JournalDomainQueueRow,
  edit?: AttachmentEdit
) {
  if (!edit) {
    return row
  }
  if (!isDeepStrictEqual(edit.expected, snapshot(db, target, row))) {
    refuseAttachmentRetry()
  }
  return { ...row, attachmentEvidence: edit.replacement }
}

export function checkAttachmentRetry(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  row: JournalDomainQueueRow,
  stateDirectory: string,
  expected?: AttachmentSnapshot
) {
  if (expected && !isDeepStrictEqual(expected, snapshot(db, target, row))) {
    refuseAttachmentRetry()
  }
  if (!expected) {
    const source = row.card.consumedAs ?? row.card.messageId
    const prior = readJournalDomainSubmissionAttempt(db, target, source, false)
    if (
      row.writerTarget ||
      !prior ||
      prior.submission.payloadFingerprint !== row.card.fingerprint
    ) {
      throw new AgentSessionRefusalError(
        refuseUnclassified(
          'agent_session_operation_invalid',
          'Review the current queued message before retrying.'
        )
      )
    }
  }
  if (
    (!expected?.evidence || !row.attachmentEvidence) &&
    agentSessionAttachmentReferences(agentSessionAttachmentStoreRoot(stateDirectory), row.card.body)
      .size
  ) {
    refuseAttachmentRetry()
  }
}
