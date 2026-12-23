import { interruptedWriterRetry } from '../projection/journal-dispatch-settlement'
import { isAttachmentEvidence } from '../../agent-session-attachments/agent-session-attachment-evidence'
import type { JournalDomainQueueRow } from '../journal-domain-queue-rows'
import type Database from '../../../sqlite/sync-database'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionProvenUnwritten } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type {
  JournalDomainSubmissionFacts,
  JournalDomainSubmissionStoredFacts,
  JournalDomainSubmissionTarget
} from '../journal-domain-submission-records'
import type { JournalSubmissionInput } from '../journal-store-contracts'
import { journalDomainMessageEditHeld } from '../journal-domain-edit-leases'
import { readJournalDomainQueuePauseContext } from '../journal-domain-queue-pauses'
import { queuePauseHoldingInContext } from './queued-message-pause'
import { visibleResumableQueuePause } from './queued-message-pause-visible'
import {
  readJournalDomainLiveQueueRows,
  readJournalDomainQueuePauses
} from '../journal-domain-queue-reads'
import { isWriterRetryHold } from './queued-message-table'

function refuseRetry(message: string): never {
  throw new AgentSessionRefusalError(refuseUnclassified('agent_session_operation_invalid', message))
}

const wrongThread = 'Return to the original Codex thread before retrying this message.'
const uncertain =
  'Orca cannot verify delivery. Check the original conversation before sending again.'

/** Only a manual retry pays for checking older attempts, including batches that cleared consumedAs. */
export function assertBotWriterRetry(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  { card, writerTarget, attachmentEvidence: evidence }: JournalDomainQueueRow,
  { identity, reopenFloor }: JournalDomainSubmissionFacts,
  input: Pick<JournalSubmissionInput, 'fence' | 'targetSelection'>,
  savedAt: number
): { originalRevision: number } {
  const handle = identity.providerHandle
  if (
    identity.agent !== 'codex' ||
    handle?.agent !== 'codex' ||
    (input.targetSelection && input.targetSelection.agent !== 'codex')
  ) {
    refuseRetry(wrongThread)
  }
  const pauses = readJournalDomainQueuePauseContext(db, target, reopenFloor ?? null, [
    card.messageId
  ])
  const holding = queuePauseHoldingInContext(pauses, {
    ...card,
    state: 'waiting',
    holdReason: null
  })
  if (card.holdReason !== null && !isWriterRetryHold(card.holdReason)) {
    refuseRetry('This message is still on hold.')
  }
  if (holding) {
    // A returned card alone cannot keep a reopen mark actionable after the last waiter leaves.
    const live = readJournalDomainLiveQueueRows(db, target)
    const active = readJournalDomainQueuePauses(db, target, reopenFloor ?? null, live)
    if (
      holding.reason === 'cleared' ||
      visibleResumableQueuePause(
        // A clear can hide the banner while Stop still holds the queue.
        active.filter((pause) => pause.reason !== 'cleared'),
        live.map((row) => row.card)
      )
    ) {
      refuseRetry('Resume the queue before retrying this message.')
    }
  }
  if (journalDomainMessageEditHeld(db, target, card.messageId, savedAt)) {
    refuseRetry('Finish editing this message before retrying it.')
  }
  if (
    db
      .prepare(`SELECT 1 FROM journal_queue_cards WHERE session_id=? AND epoch=?
    AND state IN ('waiting','returned') AND (position,message_id)<(?,?) LIMIT 1`)
      .get(target.sessionId, target.epoch, card.position, card.messageId)
  ) {
    refuseRetry('Resolve the earlier queued messages before retrying this message.')
  }
  const rows = db
    .prepare(`SELECT a.message_id,a.attempt_sequence,a.payload_json,a.facts_json,
    a.admission_family_id,a.admitted_personal,a.echo_observed,a.dispatch_state,a.codex_turn_id,
    a.handover_fence,h.context_boundary,r.message_id AS receipt
    FROM journal_submission_attempts a
    JOIN journal_chat_state h USING(session_id,epoch)
    LEFT JOIN journal_send_receipts r USING(session_id,epoch,message_id)
    WHERE a.session_id=? AND a.epoch=? AND
      (a.message_id=? OR a.admission_family_id=? OR (a.admission_family_id GLOB 'queue-batch:*' AND EXISTS(
        SELECT 1 FROM json_each(a.facts_json,'$.admission.batchMessageIds') WHERE value=?)))
    ORDER BY a.attempt_sequence DESC,a.attempt_index DESC,a.ordinal DESC`)
    .all(target.sessionId, target.epoch, card.messageId, card.messageId, card.messageId)
  if (!rows.length) {
    refuseRetry(uncertain)
  }
  const digests = new Map<string, string>()
  if (evidence !== undefined) {
    if (!isAttachmentEvidence(evidence)) {
      refuseRetry(uncertain)
    }
    for (const file of evidence.files) {
      if (digests.has(file.uploadId) && digests.get(file.uploadId) !== file.digest) {
        refuseRetry(uncertain)
      }
      digests.set(file.uploadId, file.digest)
    }
  }
  let foundRefusal = false
  // Insertion starts at 1. Each proven single-card consume and return adds two revisions.
  let originalRevision = 1
  for (const row of rows) {
    const send: AgentJournalSubmission = JSON.parse(String(row.payload_json))
    const facts: JournalDomainSubmissionStoredFacts = JSON.parse(String(row.facts_json))
    const source = facts.admission?.providerHandle
    const batch = facts.admission?.batchMessageIds
    const targets = facts.admission?.batchWriterTargets
    const member = Array.isArray(batch) ? batch.indexOf(card.messageId) : -1
    // A legacy batch proves membership only. Never borrow a sibling's binding across leases.
    if (
      targets !== undefined &&
      (!Array.isArray(targets) ||
        !batch ||
        batch.length < 2 ||
        targets.length !== batch.length ||
        member < 0 ||
        batch.lastIndexOf(card.messageId) !== member ||
        targets[member] !== writerTarget)
    ) {
      refuseRetry(uncertain)
    }
    const recordedTarget = batch ? targets?.[member] : facts.admission?.writerTarget
    const sameTarget = !!writerTarget && recordedTarget === writerTarget
    // A pending marker alone never proves non-delivery, even for an identical provider error.
    const ownerBlocked =
      sameTarget &&
      send.queuedMessageId === card.messageId &&
      send.rejection?.kind === 'accountSwitchInProgress' &&
      facts.handover?.ownerBlockedBeforeEnqueue === true &&
      !facts.handover.recovered &&
      !facts.rejection &&
      !send.recovered
    const returnedBeforeHandover =
      send.queuedMessageId === card.messageId &&
      !facts.handover &&
      row.handover_fence === null &&
      (interruptedWriterRetry(send) ||
        (sameTarget && send.handoverRecorded === true && send.handedOverAt === undefined))
    // Restart or another turn can advance the lease. Only a matching, host-bound target survives it.
    const sameTargetOnNewerLease = send.fence < input.fence && sameTarget
    if (
      source?.kind !== 'codex' ||
      source.threadId !== handle.nativeId ||
      (row === rows[0] && send.fence !== input.fence && !sameTargetOnNewerLease) ||
      Number(row.attempt_sequence) < Number(row.context_boundary)
    ) {
      refuseRetry(wrongThread)
    }
    if (evidence && !batch) {
      const old = facts.admission.attachmentEvidence
      if (
        old === undefined
          ? send.payloadFingerprint === card.fingerprint
          : !isAttachmentEvidence(old) ||
            old.files.some(
              (file) => digests.has(file.uploadId) && digests.get(file.uploadId) !== file.digest
            )
      ) {
        refuseRetry('Attachment history is inconsistent. Select the original file again.')
      }
    }
    const linked = batch
      ? member >= 0 &&
        send.queuedMessageId === row.admission_family_id &&
        send.queuedMessageId === `queue-batch:${send.clientMessageId}`
      : row.admission_family_id === null
        ? send.clientMessageId === card.messageId && send.keptAsQueuedMessageId === card.messageId
        : send.queuedMessageId === card.messageId && row.admission_family_id === card.messageId
    if (
      !linked ||
      send.clientMessageId !== row.message_id ||
      !row.admitted_personal ||
      (facts.admission.origin === 'host' &&
        facts.admission.sourceKind !== 'user' &&
        !send.queuedMessageId) ||
      row.dispatch_state !== 'rejected' ||
      send.dispatchState !== 'rejected' ||
      send.answeredInTurn ||
      send.providerItemId !== null ||
      row.receipt !== null ||
      row.echo_observed ||
      row.codex_turn_id !== null ||
      (facts.normalizedHandOff && !ownerBlocked) ||
      !agentJournalSubmissionProvenUnwritten(send) ||
      ((facts.handover || row.handover_fence !== null) &&
        !readAgentSessionFailureFact(send.rejection)?.neverReachedAgent)
    ) {
      refuseRetry(uncertain)
    }
    if (row === rows[0] && card.consumedAs !== null && card.consumedAs !== send.clientMessageId) {
      refuseRetry(uncertain)
    }
    const refusedBeforeDispatch =
      send.queuedMessageId === card.messageId &&
      (send.rejection?.kind === 'attachmentInvalid' ||
        send.rejection?.kind === 'accountSwitchInProgress') &&
      readAgentSessionFailureFact(send.rejection)?.neverReachedAgent === true
    const writerRefusal =
      readAgentSessionFailureFact(send.rejection)?.kind === 'conversationOpenElsewhere'
    if (
      (returnedBeforeHandover || writerRefusal || refusedBeforeDispatch) &&
      send.queuedMessageId === card.messageId &&
      send.payloadFingerprint === card.fingerprint
    ) {
      originalRevision += 2
    }
    if (writerRefusal) {
      foundRefusal = true
    } else if (!foundRefusal && !returnedBeforeHandover && !refusedBeforeDispatch) {
      refuseRetry(uncertain)
    }
  }
  if (!foundRefusal) {
    refuseRetry(uncertain)
  }
  return { originalRevision }
}
