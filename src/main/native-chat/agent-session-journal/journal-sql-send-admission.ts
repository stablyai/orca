import { AGENT_CONVERSATION_CHANGED_MESSAGE } from '#shared/agent-conversations/agent-conversation-contracts'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import type Database from '../../sqlite/sync-database'
import { pendingPromptsAllUnanswerableHere } from '../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { refuse } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { journalDomainInputEligibility } from './input-order/journal-domain-input-eligibility'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { journalDomainSubmission } from './status/journal-domain-status-inputs'
import { journalDomainLinkedInputs } from './input-order/journal-domain-input-populations'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { nextJournalDomainQueueCard } from './submissions/journal-domain-submission-consume'
import {
  journalFailureHoldsSend,
  journalRoomPostWaits,
  readJournalDomainQueueStopState
} from './queued-messages/journal-domain-queue-pauses'
import { readJournalSqlSweepCut } from './continuation/journal-sql-signed-out-continue'
import { isJournalSqlLatestFailedTurn } from './continuation/journal-sql-failed-turn-continuation'
import { journalQueueStopHolds } from './queued-messages/queued-message-pause-marks'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainQueueCommand } from './queued-messages/journal-domain-queue-command'
import {
  journalDomainCarriedCards,
  settleJournalDomainCarriedCards
} from './queued-messages/journal-domain-carried-cards'
import { finishJournalSqlCommand, journalSqlInputCoordinates } from './journal-sql-command-result'
import { journalDomainPublicCursor } from './context-epochs/journal-domain-context-replacement'
import { journalConversationTokenMatches } from './context-epochs/journal-context-epoch'
import {
  queuedMessagePublishedBytesRefusal,
  publishedQueuedBodyBytes
} from './queued-messages/queued-message-published-bytes'
import type { JournalWriterCommand } from './writing/journal-writer-command'
import type { JournalSendAdmissionResult } from './journal-send-admission'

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
  if (!journalConversationTokenMatches(db, target, operation.expectedConversationToken)) {
    return refused(
      refuse(
        'agent_session_operation_invalid',
        { reason: 'continuationSuperseded' },
        AGENT_CONVERSATION_CHANGED_MESSAGE
      )
    )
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
  let staleCard = false
  if (operation.fromAgent || !pendingPromptsAllUnanswerableHere(eligibility.prompts)) {
    queue = eligibility.prompts.length > 0 || eligibility.work.working() || !!eligibility.pending
    queue ||= operation.fromAgent && journalFailureHoldsSend(db, scope, facts, input.body.from)
    if (!queue) {
      const next = nextJournalDomainQueueCard(db, scope, {
        reopenFloor: facts.reopenFloor ?? null,
        now: savedAt,
        automatic: failedTurn,
        queueBehindFailure: operation.queueBehindFailure,
        steer: false,
        mail: facts.mail,
        // Unclaimed mail must not supersede a continuation of the turn that held it.
        releasedMailTurn: operation.continuationOfTurnItemId ? undefined : facts.releasedMailTurn
      })
      if (next.kind === 'needs-custody') {
        return empty(next)
      }
      queue = next.kind === 'selected' && (next.card !== null || next.failureHeld === true)
      staleCard = queue && next.kind === 'selected' && next.owed === 'stale'
    }
  }
  // Orca's own continue, sent for nobody, goes ahead of a group's posts.
  const post =
    (input.origin !== 'host' || input.source) && !orchestrationMailNotice(input.body.from)
  queue ||= operation.owesWork === true || (!!post && journalRoomPostWaits(db, scope, facts))
  if (failedTurn && queue) {
    return staleCard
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
      readJournalSqlSweepCut(eligibility.context, operation.continuationOfTurnItemId)
        ?.turnItemId !== operation.continuationOfTurnItemId)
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
          ...(operation.expectedConversationToken !== undefined
            ? { expectedConversationToken: operation.expectedConversationToken }
            : {}),
          steerIntoTurnItemId: operation.steerIntoTurnItemId,
          steerWithRunningTurnOptions: operation.steerWithRunningTurnOptions,
          followsChatModel: operation.followsChatModel,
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
  const targetSel = input.targetSelection
  const switches =
    targetSel !== undefined &&
    eligibility.record !== null &&
    targetSel.agent !== eligibility.record.provider
  const targetOpts = Object.keys(targetSel?.options ?? {}).length ? targetSel?.options : undefined
  const submissionInput = targetOpts
    ? { ...input, options: targetOpts }
    : switches
      ? { ...input, options: undefined }
      : input
  const subOp = {
    kind: 'submission' as const,
    input:
      operation.expectedConversationToken !== undefined
        ? { ...submissionInput, expectedConversationToken: operation.expectedConversationToken }
        : submissionInput
  }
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
