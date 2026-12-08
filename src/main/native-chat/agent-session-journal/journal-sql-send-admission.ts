import type Database from '../../sqlite/sync-database'
import { pendingPromptsAllUnanswerableHere } from '../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { refuse } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { journalDomainInputEligibility } from './journal-domain-input-eligibility'
import { JournalSqlScope } from './journal-sql-scope'
import { journalDomainSubmission } from './journal-domain-status-inputs'
import { journalDomainLinkedInputs } from './journal-domain-input-populations'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import {
  readJournalDomainQueuePauseContext,
  readJournalDomainQueueStopState
} from './journal-domain-queue-pauses'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'
import { isJournalSqlLatestFailedTurn } from './journal-sql-failed-turn-continuation'
import { failureHoldsMail } from './queued-messages/queued-message-pause'
import { journalQueueStopHolds } from './queued-messages/queued-message-pause-marks'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainQueueCommand } from './journal-domain-queue-command'
import {
  journalDomainCarriedCards,
  settleJournalDomainCarriedCards
} from './journal-domain-carried-cards'
import { finishJournalSqlCommand, journalSqlInputCoordinates } from './journal-sql-command-result'
import { journalDomainPublicCursor } from './journal-domain-context-replacement'
import {
  queuedMessagePublishedBytesRefusal,
  publishedQueuedBodyBytes
} from './queued-messages/queued-message-published-bytes'
import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalSendAdmissionResult } from './journal-send-admission'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { readJournalDomainSubmissionAttempt } from './journal-domain-submission-records'
import { journalDomainLastRetry } from './journal-domain-retry-lineage'

/** Replay, queue eligibility, byte budget and acceptance share this writer position. */
export function applyJournalSqlSendAdmission(
  db: Database.Database,
  stateDirectory: string,
  command: JournalWriterCommand & {
    operation: Extract<JournalWriterCommand['operation'], { kind: 'send-admission' }>
  },
  savedAt: number
) {
  const { operation, facts, target } = command
  if (!facts?.send) {
    throw new Error('send admission requires captured live authority')
  }
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(...scope.prefix)!
  const empty = (value: JournalSendAdmissionResult) =>
    finishJournalSqlCommand(
      db,
      stateDirectory,
      { ...command, effects: undefined },
      {
        cursor: { epoch: target.epoch, sequence: Number(head.last_sequence) },
        inputChanged: false,
        items: [],
        cards: [],
        receipts: []
      },
      value,
      []
    )
  const { input } = operation
  const id = input.clientMessageId
  const draft = journalDomainQueueRow(db, scope, id)?.card
  const consumed =
    draft?.state === 'dispatched' && draft.consumedAs !== null
      ? journalDomainSubmission(scope, draft.consumedAs)
      : undefined
  const handoff = draft
    ? undefined
    : journalDomainLinkedInputs(scope, id).reduce<ReturnType<typeof journalDomainSubmission>>(
        (best, send) =>
          send.queuedMessageId === id &&
          (send.submittedSequence ?? 0) >= (best?.submittedSequence ?? 0)
            ? send
            : best,
        undefined
      )
  if (draft || handoff) {
    const submitted = consumed || (!draft && handoff?.dispatchState !== 'rejected')
    return empty({
      kind: 'admitted',
      value: submitted
        ? { clientMessageId: id, submission: { ...(consumed ?? handoff!) } }
        : {
            clientMessageId: id,
            queued: {
              messageId: id,
              position: draft?.position ?? 0,
              state: draft?.state ?? 'withdrawn'
            }
          }
    })
  }
  const refused = (refusal: ReturnType<typeof refuse>) => empty({ kind: 'refused', refusal })
  const existing = journalDomainSubmission(scope, id)
  if (existing) {
    return existing.payloadFingerprint !== input.payloadFingerprint
      ? refused(
          refuse(
            'agent_session_operation_invalid',
            { reason: 'messageIdReused' },
            `Message id ${id} was already used for another send.`
          )
        )
      : empty({ kind: 'admitted', value: { clientMessageId: id, submission: existing } })
  }
  if (
    operation.expectedEpoch !== undefined &&
    journalDomainPublicCursor(db, target, Number(head.last_sequence)).epoch !==
      operation.expectedEpoch
  ) {
    return refused(
      refuse(
        'agent_session_operation_invalid',
        { reason: 'continuationSuperseded' },
        'This chat’s conversation was replaced before the send was admitted.'
      )
    )
  }
  const requestedRetry = input.retryOfClientMessageId
  let retryId: string | undefined
  if (requestedRetry) {
    const requested = readJournalDomainSubmissionAttempt(db, target, requestedRetry)
    retryId = requested?.submission.retryOfClientMessageId ?? requestedRetry
    const original =
      retryId === requestedRetry
        ? requested
        : readJournalDomainSubmissionAttempt(db, target, retryId)
    const originalBody = original?.admission.body
    if (
      input.origin !== 'client' ||
      requested?.submission.dispatchState !== 'rejected' ||
      !readAgentSessionFailureFact(requested.submission.rejection)?.instructionRecovery ||
      original?.submission.origin !== 'client' ||
      original.submission.dispatchState !== 'rejected' ||
      original.submission.retryOfClientMessageId !== undefined ||
      !readAgentSessionFailureFact(original.submission.rejection)?.instructionRecovery ||
      original.submission.payloadFingerprint !== input.payloadFingerprint ||
      requested.submission.payloadFingerprint !== input.payloadFingerprint ||
      originalBody?.role !== 'user' ||
      originalBody.from ||
      journalDomainLastRetry(scope, retryId, true)
    ) {
      return refused(
        refuse(
          'agent_session_operation_invalid',
          { reason: 'messageIdReused' },
          'This message has already been retried or has changed.'
        )
      )
    }
  }
  const eligibility = journalDomainInputEligibility(scope, facts.send)
  const superseded = () =>
    refused(
      refuse(
        'agent_session_operation_invalid',
        { reason: 'continuationSuperseded' },
        'This chat has moved on. Check the latest messages before continuing.'
      )
    )
  const launch = operation.expectedContinuationLaunch
  // Provider startup may prove a launch while this send waits for the writer.
  if (
    launch &&
    (eligibility.record?.lease.runtimeFence !== launch.runtimeFence ||
      eligibility.record?.launchedAccount?.fence !== launch.launchFence)
  ) {
    return superseded()
  }
  if (eligibility.blocked) {
    return refused(
      refuse(
        'agent_session_operation_unknown',
        { reason: 'rewindUnconfirmed', rewindReason: 'outcome-unknown' },
        'agent_session_rewind:outcome-unknown'
      )
    )
  }
  // A connector message's carried cards: read again here, so a Retry or edit since never sends twice.
  const carried = journalDomainCarriedCards(db, scope, input.body, savedAt)
  if (!carried) {
    return superseded()
  }
  const settleCarried = () =>
    settleJournalDomainCarriedCards(db, scope, id, carried, { fence: input.fence, savedAt })
  const failedTurn =
    operation.continuationOfTurnItemId !== undefined && operation.continuationMode === 'failed-turn'
  if (failedTurn) {
    const stop = readJournalDomainQueueStopState(db, scope)
    if (
      !isJournalSqlLatestFailedTurn(eligibility.context, operation.continuationOfTurnItemId!) ||
      journalQueueStopHolds(stop.marks, stop.latestAcceptedTurnSequence)
    ) {
      return superseded()
    }
  }
  let queue = false
  let staleMail = false
  if (
    !retryId &&
    !operation.instructionWriterUnresolved &&
    (operation.fromAgent || !pendingPromptsAllUnanswerableHere(eligibility.prompts))
  ) {
    queue = eligibility.prompts.length > 0 || eligibility.work.working() || !!eligibility.pending
    if (!queue && operation.fromAgent) {
      queue = readJournalDomainQueuePauseContext(
        db,
        scope,
        facts.reopenFloor ?? null,
        []
      ).pauses.some(failureHoldsMail)
    }
    if (!queue) {
      const next = nextJournalDomainQueueCard(db, scope, {
        reopenFloor: facts.reopenFloor ?? null,
        now: savedAt,
        automatic: failedTurn,
        steer: false,
        mail: facts.mail
      })
      if (next.kind === 'needs-custody') {
        return empty(next)
      }
      queue = next.kind === 'selected' && next.card !== null
      staleMail = queue && next.kind === 'selected' && next.owed === 'stale'
    }
  }
  if (operation.owesWork) {
    queue = true
  }
  if (failedTurn && queue) {
    return staleMail
      ? empty({
          kind: 'refused',
          refusal: refuse(
            'agent_session_operation_invalid',
            { reason: 'messagesUnsettled' },
            'Queued coordinator mail is stale; check the chat before continuing.'
          )
        })
      : superseded()
  }
  if (
    !failedTurn &&
    operation.continuationOfTurnItemId !== undefined &&
    (queue ||
      readJournalSqlUsageLimitCut(eligibility.context)?.turnItemId !==
        operation.continuationOfTurnItemId)
  ) {
    return superseded()
  }
  if (queue) {
    // Cards this message carries leave the queue with it; its own body already holds their text.
    const carriedIds = carried.map((row) => row.card.messageId)
    const queuedBytes = Number(
      db
        .prepare(`SELECT COALESCE(SUM(length(CAST(json_extract(payload_json,'$.body') AS BLOB))),0) AS bytes
      FROM journal_queue_cards WHERE session_id=? AND epoch=? AND state IN ('waiting','returned')
        AND message_id NOT IN (SELECT value FROM json_each(?))`)
        .get(...scope.prefix, JSON.stringify(carriedIds))!.bytes
    )
    const refusal = queuedMessagePublishedBytesRefusal(
      queuedBytes + publishedQueuedBodyBytes(input.body),
      operation.fromPerson
    )
    if (refusal) {
      return empty({ kind: 'refused', refusal })
    }
    const settled = settleCarried()
    const result = applyJournalDomainQueueCommand(
      db,
      stateDirectory,
      target,
      {
        kind: 'queue-insert',
        input: {
          messageId: id,
          body: input.body,
          options: input.options,
          ...(input.options && eligibility.record
            ? { optionsAgent: eligibility.record.provider }
            : {}),
          targetSelection: input.targetSelection,
          deliveryMode: operation.deliveryMode,
          unattended: !operation.fromPerson,
          ...(input.origin === 'client' ? { requireAttachments: true as const } : {})
        }
      },
      savedAt
    )
    if (result.result.kind !== 'queue-insert') {
      throw new Error('send admission did not insert its queue card')
    }
    const { position, state } = result.result.card
    return finishJournalSqlCommand(
      db,
      stateDirectory,
      command,
      { ...result, cards: [...settled.cards, ...result.cards], items: [], receipts: [] },
      {
        kind: 'admitted',
        value: { clientMessageId: id, queued: { messageId: id, position, state } }
      },
      [...settled.coordinates, { kind: 'queue', epoch: target.epoch, seq: result.cursor.sequence }]
    )
  }
  if (operation.queueOnly) {
    return empty({ kind: 'immediate' })
  }
  const settled = settleCarried()
  const retryInput = retryId ? { ...input, retryOfClientMessageId: retryId } : input
  const targetSel = input.targetSelection
  const switches =
    targetSel !== undefined &&
    eligibility.record !== null &&
    targetSel.agent !== eligibility.record.provider
  const targetOpts = Object.keys(targetSel?.options ?? {}).length ? targetSel?.options : undefined
  const submissionInput = targetOpts
    ? { ...retryInput, options: targetOpts }
    : switches
      ? { ...retryInput, options: undefined }
      : retryInput
  const subOp = { kind: 'submission' as const, input: submissionInput }
  const result = applyJournalDomainSubmission(db, stateDirectory, target, subOp, facts, savedAt)
  const submission = journalDomainSubmission(scope, id)
  if (!submission) {
    throw new Error('agent_session_submission_lost')
  }
  return finishJournalSqlCommand(
    db,
    stateDirectory,
    command,
    { ...result, cards: [...settled.cards, ...result.cards] },
    { kind: 'admitted', value: { clientMessageId: id, submission } },
    [...settled.coordinates, ...journalSqlInputCoordinates(target.epoch, result.coordinates)],
    result.items.map((item) => item.itemId)
  )
}
