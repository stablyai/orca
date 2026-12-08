import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { getJournalInputOrder } from '../input-order/journal-input-order-registry'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { journalRenderItem } from '../projection/journal-render-item'
import { statedOrDerivedTurnScope, upsertJournalItem } from '../projection/journal-item-fold'
import type { JournalReducerState } from '../projection/journal-reducer'
import type { JournalRow } from '../durable-rows/journal-row-schema'
import { journalDispatchRowApplies } from '../projection/journal-dispatch-settlement'
import { DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED } from '../projection/journal-dispatch-doubt-reasons'
import { dispatchWasWithdrawn } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  journalInputSourceBody,
  journalInputSourceSequence
} from '../input-order/journal-input-source'

export function applyJournalSubmission(
  state: JournalReducerState,
  row: Extract<JournalRow, { kind: 'submission' }>
): void {
  state.submissions.set(row.clientMessageId, journalSubmissionFromRow(row))
  const itemId = agentJournalSubmissionKey(row.clientMessageId)
  // Delayed handovers belong to no turn until dispatch names one.
  const turnScope = row.handoverRecorded
    ? AGENT_JOURNAL_THREAD_SCOPE
    : statedOrDerivedTurnScope(state, row)
  upsertJournalItem(
    state,
    itemId,
    0,
    journalRenderItem(itemId, 0, row.body, row, turnScope),
    // User messages retain admission provenance, not provider execution ownership.
    { fence: row.fence }
  )
}

export function journalSubmissionFromRow(
  row: Extract<JournalRow, { kind: 'submission' }>
): AgentJournalSubmission {
  const options = readAgentSessionExecutionOptions(row.options)
  return {
    clientMessageId: row.clientMessageId,
    ...(row.retryOfClientMessageId ? { retryOfClientMessageId: row.retryOfClientMessageId } : {}),
    fence: row.fence,
    payloadFingerprint: row.payloadFingerprint,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: row.ts,
    resolvedAt: null,
    submittedSequence: row.seq,
    ...(row.handoverRecorded ? { handoverRecorded: true, acceptedSequence: row.seq } : {}),
    ...(typeof row.queuedMessageId === 'string' && row.queuedMessageId.length > 0
      ? { queuedMessageId: row.queuedMessageId }
      : {}),
    ...(row.origin === 'client' || row.origin === 'host' ? { origin: row.origin } : {}),
    ...(row.usageLimitContinuation ? { usageLimitContinuation: row.usageLimitContinuation } : {}),
    // Preserve source presence: unknown/unreadable kinds must not become legacy user sends.
    ...(row.source !== undefined ? { source: { kind: storedSourceKind(row.source) } } : {}),
    ...(options ? { options } : {}),
    ...(row.targetSelection ? { targetSelection: row.targetSelection } : {})
  }
}

/** Place at handover, after intervening work; scope legacy rows from the handover position. */
export function placeHandedOverMessage(
  state: JournalReducerState,
  submission: AgentJournalSubmission,
  row: Extract<JournalRow, { kind: 'dispatch' }>
): void {
  const itemId = agentJournalSubmissionKey(submission.clientMessageId)
  const item = state.items.get(itemId)
  if (!submission.handoverRecorded || !item) {
    return
  }
  const { sequenceIndex: _acceptedAt, ...accepted } = item
  const place = {
    sequence: row.seq,
    observedAt: row.ts,
    turnScope: row.turnScope ?? state.derivedTurnScope.scopeFor(item.body)
  }
  state.items.set(itemId, { ...accepted, ...place })
  getJournalInputOrder(state)?.noteItem(state, itemId)
  if (submission.queuedMessageId !== undefined) {
    state.queuedHandOffPlaces.set(submission.clientMessageId, place)
  }
}

/**
 * A queued card's hand-off refused with no proof the agent never got it: it may have run, so its
 * message reads as sent and is never sent again. With a turn it was answered into, it reads as
 * that turn's unconfirmed message, where it was handed over, and the turn's own end says Stop; a
 * withdrawal before any turn opened reads as a person's own send a Stop took back. Derived on
 * every fold from the stored rejection, which stays as written.
 */
export function foldQueuedHandOffInDoubt(submission: AgentJournalSubmission): void {
  if (dispatchWasWithdrawn(submission) && !submission.answeredInTurn) {
    return
  }
  submission.dispatchState = 'unknown'
  submission.reason = DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED
  submission.recovered = true
  delete submission.rejection
}

export function placeQueuedHandOffInDoubt(
  state: JournalReducerState,
  submission: AgentJournalSubmission
): void {
  state.normalizedHandOffs.add(submission.clientMessageId)
  const itemId = agentJournalSubmissionKey(submission.clientMessageId)
  const item = state.items.get(itemId)
  const place = state.queuedHandOffPlaces.get(submission.clientMessageId)
  if (item && place) {
    const { sequenceIndex: _rejectedAt, ...rest } = item
    state.items.set(itemId, { ...rest, ...place })
    getJournalInputOrder(state)?.noteItem(state, itemId)
  }
  if (dispatchWasWithdrawn(submission) && !submission.answeredInTurn) {
    delete submission.queuedMessageId
  }
}

/** Place proven rejections at settlement in thread scope; uncertain deliveries retain their position. */
export function placeRejectedMessage(
  state: JournalReducerState,
  submission: AgentJournalSubmission,
  row: Extract<JournalRow, { kind: 'dispatch' }>
): void {
  const itemId = agentJournalSubmissionKey(submission.clientMessageId)
  const item = state.items.get(itemId)
  if (row.state !== 'rejected' || !item) {
    return
  }
  const { sequenceIndex: _placed, ...rest } = item
  state.items.set(itemId, {
    ...rest,
    sequence: row.seq,
    observedAt: row.ts,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
  getJournalInputOrder(state)?.noteItem(state, itemId)
}

export function acceptSubmissionFromProviderItem(
  state: JournalReducerState,
  providerItemId: string,
  resolvedItemId: string,
  row: Pick<JournalRow, 'epoch' | 'seq' | 'fence' | 'ts'>
): void {
  if (providerItemId === resolvedItemId) {
    return
  }
  state.inputs.echoes.add(resolvedItemId)
  const submission = getJournalInputOrder(state)?.inputForItem(resolvedItemId)
  if (!submission || !journalDispatchRowApplies(submission)) {
    return
  }
  submission.fence = row.fence
  submission.dispatchState = 'accepted'
  state.inputs.candidates.delete(submission.clientMessageId)
  state.inputs.revision++
  noteTurnAccepted(state, submission)
  submission.providerItemId = providerItemId
  submission.reason = null
  submission.resolvedAt = row.ts
  delete submission.recovered
  state.receipts.set(submission.clientMessageId, {
    clientMessageId: submission.clientMessageId,
    providerItemId,
    cursor: { epoch: row.epoch, sequence: row.seq },
    acceptedAt: row.ts
  })
}

/** Acceptance lifts the pauses allowed by the input's saved provenance. */
export function noteTurnAccepted(
  state: JournalReducerState,
  submission: Pick<
    AgentJournalSubmission,
    'acceptedSequence' | 'queuedMessageId' | 'source' | 'origin'
  >
): void {
  if (submission.acceptedSequence !== undefined) {
    state.latestAcceptedTurnSequence = Math.max(
      state.latestAcceptedTurnSequence,
      submission.acceptedSequence
    )
    getJournalInputOrder(state)?.notePersonAcceptance(submission)
  }
}

/** Unreadable source kinds stay distinct from personal sends. */
function storedSourceKind(stored: unknown): string {
  return typeof stored === 'object' &&
    stored !== null &&
    'kind' in stored &&
    typeof stored.kind === 'string'
    ? stored.kind
    : ''
}

/** A row keeps who requested it even when explicit Send supplies a client-origin attempt. */
export function journalSubmissionIsPersonal(
  state: { queue: Pick<JournalReducerState['queue'], 'cards'> },
  submission: Pick<AgentJournalSubmission, 'queuedMessageId' | 'source' | 'origin'>
): boolean {
  if (submission.queuedMessageId !== undefined) {
    const card = state.queue.cards.get(submission.queuedMessageId)
    return Boolean(
      card &&
      card.unattended !== true &&
      !card.body.from &&
      !orchestrationMailNotice(card.body.from)
    )
  }
  return (
    submission.source?.kind === 'user' ||
    (submission.source === undefined && submission.origin === 'client')
  )
}

/** Old importers could remove a completed card while retaining its original personal request. */
export function journalLegacySubmissionIsPersonal(
  state: Pick<JournalReducerState, 'queue' | 'inputs' | 'epoch'>,
  submission: AgentJournalSubmission
): boolean {
  if (!submission.queuedMessageId || state.queue.cards.has(submission.queuedMessageId)) {
    return journalSubmissionIsPersonal(state, submission)
  }
  const admission = state.inputs.sources.get(submission.clientMessageId)
  const request = admission?.kind === 'submission' ? admission : admission?.submission
  const body = journalInputSourceBody(admission)
  return Boolean(
    admission?.epoch === state.epoch &&
    request?.queuedMessageId === submission.queuedMessageId &&
    request?.origin === 'client' &&
    request.source === undefined &&
    request.payloadFingerprint === submission.payloadFingerprint &&
    journalInputSourceSequence(admission) === submission.acceptedSequence &&
    body &&
    !body.from
  )
}
