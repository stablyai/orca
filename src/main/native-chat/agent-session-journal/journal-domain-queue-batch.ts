import { isStructuredAgentSessionCommandTurnId } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { structuredMessageSteeringOptionsDiffer } from '../../../shared/agent-session/options/codex-message-compiler'
import { isTeammatesMessage } from '#shared/agent-session/journal/agent-journal-typed-by'
import { QueuedMessageNotOwedError } from './queued-messages/queued-message-consume-error'
import type Database from '../../sqlite/sync-database'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { queueBatchCompatibility } from '../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { queuedMessageShowsAsCard as showsCard } from '../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import { combinedQueueBody, refuseBatch } from './queued-messages/journal-domain-queue-batch-body'
import { journalDomainHeldMessageIds } from './queued-messages/journal-domain-edit-leases'
import type { JournalAutomaticSelection } from './journal-automatic-submission'
import { journalDomainInputEligibility } from './input-order/journal-domain-input-eligibility'
import {
  readJournalDomainLiveQueueRows,
  readJournalDomainQueuePauses
} from './queued-messages/journal-domain-queue-reads'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'
import { activeUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import {
  insertJournalDomainQueueRow,
  journalDomainAdmittedPersonal as isPersonalCard,
  replaceJournalDomainQueueRow
} from './journal-domain-queue-rows'
import { appendJournalSqlEvent } from './maintenance/journal-sql-event-tail'
import type { JournalDomainSubmissionTarget } from './submissions/journal-domain-submission-records'
import type { JournalSubmissionInput } from './journal-store-contracts'
import type { JournalWriterOperation, JournalWriterTarget } from './writing/journal-writer-command'
import type { JournalWriterHostFacts } from './writing/journal-writer-host-facts'
import { writeJournalDomainQueueReopenMark } from './queued-messages/journal-domain-queue-reopen-mark'
import { queueSplitHold } from './queued-messages/queued-message-split-hold'
import { pausesAtUsageLimit, queuePauseHolding } from './queued-messages/queued-message-pause'
import { visibleResumableQueuePause } from './queued-messages/queued-message-pause-visible'
import { queueBatchRevision } from './queued-messages/queue-batch-revision'
import {
  publishedQueuedBodyBytes,
  queuedMessagePublishedBytesRefusal
} from './queued-messages/queued-message-published-bytes'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'
import { clientTargetFields, queuedCardPickedByPerson } from './journal-sql-turn-pick'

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

export type JournalBatchAuthority = JournalAutomaticSelection['authority'] & {
  live?: Pick<JournalAutomaticSelection, 'child' | 'steering'>
}

/** The displayed batch and current-work check share the submission transaction. */
export function admitJournalQueueBatch(
  db: Database.Database,
  target: JournalWriterTarget,
  operation: Extract<JournalWriterOperation, { kind: 'queue-batch' }>,
  facts: JournalWriterHostFacts & { send?: JournalBatchAuthority },
  savedAt: number
) {
  const { batch, clientMessageId, fence } = operation
  if (facts.send?.handle !== target.ownerToken) {
    refuseBatch('changed')
  }
  if (isBotGroupMemberSession(target.sessionId)) {
    refuseBatch('separate')
  }
  const authority = facts.send
  const readWork = () => {
    const state = journalDomainInputEligibility(
      new JournalSqlScope(db, target.sessionId, target.epoch),
      authority
    )
    if (state.blocked || !state.record) {
      refuseBatch('unavailable')
    }
    if (state.prompts.length) {
      refuseBatch('prompt')
    }
    return { ...state, record: state.record }
  }
  const liveWork = batch.liveTurnId === undefined ? undefined : readWork()
  const liveSelection = liveWork && authority.live
  if (liveWork) {
    if (!liveWork.activeTurnId || liveWork.activeTurnId !== batch.liveTurnId) {
      refuseBatch('changed')
    }
    const child = liveSelection?.child
    if (
      liveWork.pending ||
      liveWork.handover.length ||
      isStructuredAgentSessionCommandTurnId(liveWork.activeTurnId) ||
      !child?.ready ||
      child.closing ||
      child.stopping ||
      child.fence !== operation.fence ||
      authority.child?.fence !== child.fence
    ) {
      refuseBatch('unavailable')
    }
  }
  const live = readJournalDomainLiveQueueRows(db, target)
  const liveCards = live.map(({ card, revision }) => ({ ...card, rowRevision: revision }))
  const pauses = readJournalDomainQueuePauses(
    db,
    target,
    facts.reopenFloor ?? null,
    live,
    facts.releasedMailTurn
  )
  if (batch.revision !== queueBatchRevision(target.epoch, liveCards, pauses)) {
    refuseBatch('changed')
  }
  const work = liveWork ?? readWork()
  if (
    !liveWork &&
    (work.work.working() || work.activeTurnId || work.pending || work.handover.length)
  ) {
    refuseBatch('working')
  }

  // The published pause leaves out a standing limit's own; read only for a card it alone would show.
  let paused: boolean | undefined
  const queuePaused = (): boolean => {
    if (paused === undefined) {
      const limited =
        pausesAtUsageLimit(pauses) &&
        activeUsageLimitCut(work.record, readJournalSqlUsageLimitCut(work.context)) !== null
      const shown = limited ? pauses.filter((pause) => !pause.usageLimit) : pauses
      paused = visibleResumableQueuePause(shown, liveCards) !== null
    }
    return paused
  }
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
      (!queuedMessageIsWaitingAgentMail(message) || requested.has(card.messageId)) &&
      (showsCard(message, false) ||
        ((isPersonalCard(card) || !!queuePauseHolding(pauses, card)) && queuePaused()))
    )
  })
  if (
    rows.length < 2 ||
    rows.length !== batch.messageIds.length ||
    rows.some(
      ({ card }, index) =>
        card.messageId !== batch.messageIds[index] ||
        (batch.liveTurnId !== undefined &&
          card.steerIntoTurnItemId !== undefined &&
          card.steerIntoTurnItemId !== work.activeTurnItemId)
    )
  ) {
    refuseBatch('changed')
  }
  if (journalDomainHeldMessageIds(db, target, savedAt).length) {
    refuseBatch('editing')
  }
  const compatible = queueBatchCompatibility(
    rows.map(({ card }) => card),
    work.record.provider,
    operation.picksApply === true,
    work.record.providerSwitchedAtFence
  )
  if (compatible.block) {
    refuseBatch(compatible.block)
  }
  const teammates = operation.teammatesMayRun
    ? undefined
    : rows.find(({ card }) => isTeammatesMessage(card.body.typedBy))
  if (teammates) {
    throw new QueuedMessageNotOwedError(teammates.card.messageId, 'unavailable')
  }
  const rowById = new Map(rows.map((row) => [row.card.messageId, row]))
  const runs = compatible.runs.map((run) => ({
    cards: run.cards,
    rows: run.cards.map((card) => rowById.get(card.messageId)!),
    options: run.options,
    ...(operation.picksApply && run.targetSelection ? { targetSelection: run.targetSelection } : {})
  }))
  const firstRun = runs[0]
  if (!firstRun) {
    throw new Error('queue batch produced no submissions')
  }
  if (
    liveSelection &&
    (runs.length !== 1 ||
      (firstRun.targetSelection && firstRun.targetSelection.agent !== work.record.provider) ||
      structuredMessageSteeringOptionsDiffer(liveSelection.steering, firstRun.options ?? undefined))
  ) {
    refuseBatch('settings')
  }
  if (runs.length > 1) {
    const later = runs.slice(1).map((run) => ({
      run,
      body: run.rows.length === 1 ? run.cards[0]!.body : combinedQueueBody(run.cards)
    }))
    const otherBytes = live.reduce(
      (t, { card }) =>
        requested.has(card.messageId) || (card.state !== 'waiting' && card.state !== 'returned')
          ? t
          : t + publishedQueuedBodyBytes(card.body),
      0
    )
    const remaining = later.reduce((t, e) => t + publishedQueuedBodyBytes(e.body), otherBytes)
    if (queuedMessagePublishedBytesRefusal(remaining, true)) {
      refuseBatch('limits')
    }
    const changedIds: string[] = []
    const cleared = { holdReason: null, returnedReason: null, returnedRejection: null } as const
    const waitingBase = { ...cleared, state: 'waiting' as const, consumedAs: null }
    for (const [offset, { run, body }] of later.entries()) {
      const first = run.rows[0]!
      if (run.rows.length === 1) {
        if (first.card.state !== 'waiting' || first.card.holdReason !== null) {
          replaceJournalDomainQueueRow(db, target, first, { ...first.card, ...waitingBase })
          changedIds.push(first.card.messageId)
        }
        continue
      }
      for (const row of run.rows) {
        replaceJournalDomainQueueRow(db, target, row, {
          ...row.card,
          ...cleared,
          state: 'withdrawn'
        })
        changedIds.push(row.card.messageId)
      }
      const id = `${clientMessageId}:split:${offset + 1}`
      insertJournalDomainQueueRow(db, target, {
        messageId: id,
        body,
        position: first.card.position,
        fingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
        ...waitingBase,
        queuedAt: first.card.queuedAt,
        sentAt: run.rows.reduce<number | undefined>(
          (latest, { card }) =>
            card.sentAt === undefined ? latest : Math.max(latest ?? card.sentAt, card.sentAt),
          undefined
        ),
        deliveryMode: 'queue',
        unattended: false,
        ...(run.options
          ? {
              options: run.options,
              optionsAgent: run.targetSelection?.agent ?? work.record.provider
            }
          : {}),
        ...(run.targetSelection ? { targetSelection: run.targetSelection } : {})
      })
      changedIds.push(id)
    }
    const hold = queueSplitHold(
      pauses,
      later.map(({ run }) => run.rows[0]!.card)
    )
    if (changedIds.length > 0 || hold) {
      const head = db
        .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
        .get(target.sessionId, target.epoch)
      if (!head) {
        throw new Error('queue batch targets a retired chat epoch')
      }
      const splitSeq = Number(head.last_sequence) + 1
      if (hold) {
        writeJournalDomainQueueReopenMark(db, target, splitSeq, hold.since ?? splitSeq, 'split')
      }
      const change = { items: [], submissions: [], cards: changedIds }
      appendJournalSqlEvent(db, target, splitSeq, savedAt, change, { fence, observedAt: savedAt })
    }
  }
  const firstSingle = firstRun.rows.length === 1
  const body = firstSingle ? firstRun.cards[0]!.body : combinedQueueBody(firstRun.cards)
  const input: JournalSubmissionInput = {
    clientMessageId,
    fence,
    origin: 'client',
    handoverRecorded: true,
    queuedMessageId: firstSingle ? firstRun.cards[0]!.messageId : `queue-batch:${clientMessageId}`,
    body,
    payloadFingerprint: firstSingle
      ? firstRun.cards[0]!.fingerprint
      : agentSessionSendBodyFingerprint(target.sessionId, body),
    ...(firstRun.options ? { options: firstRun.options } : {}),
    ...batchTargetFields(firstRun, operation.picksApply === true, work.record.provider)
  }
  return { input, rows: firstRun.rows }
}

/** A bare target naming the agent the chat runs only pins it, as on an immediate send; but a
 *  batch counts as picked when any of its cards picked, as that card's own send would. */
function batchTargetFields(
  run: {
    cards: readonly Parameters<typeof queuedCardPickedByPerson>[0][]
    targetSelection?: JournalSubmissionInput['targetSelection']
  },
  picksApply: boolean,
  provider: string | undefined
): Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget'> {
  const pinned = run.cards.length > 0 && run.cards.every((card) => card.defaultTarget === true)
  const fields = clientTargetFields(run.targetSelection, provider, run.targetSelection, pinned)
  const picked = picksApply
    ? run.cards.find((card) => queuedCardPickedByPerson(card, provider))
    : undefined
  if (!picked || (fields.targetSelection && !fields.defaultTarget)) {
    return fields
  }
  // The picked card joined the run on the same agent and options, so its target changes no send.
  return { targetSelection: fields.targetSelection ?? picked.targetSelection }
}
