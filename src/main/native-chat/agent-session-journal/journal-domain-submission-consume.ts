import type { JournalReopenFloor } from './queued-messages/queued-message-pause-marks'
import { QUEUE_CARD_SENDER_KIND_SQL } from './database/journal-submission-window-indexes'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type Database from '../../sqlite/sync-database'
import { journalMailSenderKey, type JournalMailCustody } from './journal-writer-host-facts'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from './queued-messages/queued-message-consume-error'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { JournalWriterOperation } from './journal-writer-command'
import type {
  JournalDomainSubmissionFacts,
  JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import {
  journalDomainAdmittedPersonal,
  journalDomainQueueRow,
  readJournalDomainQueueRow,
  type JournalDomainQueueRow
} from './journal-domain-queue-rows'
import { readJournalDomainQueuePauseContext } from './journal-domain-queue-pauses'
import { queuePauseHoldingInContext } from './queued-messages/queued-message-pause'
import { assertQueuedCardConsumable } from './queued-messages/journal-queue-mail-eligibility'
import { checkAttachmentRetry } from './queued-messages/journal-attachment-check'
import {
  isWriterConflictCard,
  needsWriterProtection,
  refuseAttachmentRetry,
  refuseWriterDestination
} from './queued-messages/journal-writer-intent'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { QueuedMessageNotOwedError } from './queued-messages/queued-message-consume-error'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'
import { assertBotWriterRetry } from './queued-messages/journal-bot-writer-retry'

type Submission = Extract<JournalWriterOperation, { kind: 'submission' }>

type JournalDomainQueueSelection = {
  reopenFloor: JournalReopenFloor | null
  /** Wall-clock milliseconds that decide which persisted edit holds are live. */
  now: number
  steer: boolean
  activeTurnItemId?: string
  /** Manual sends pass edit holds; automatic delivery waits behind them. */
  automatic: boolean
  releasedMailTurn?: string
  mail?: JournalMailCustody
  /** Only other agents' mail may join a turn that has not taken in earlier mail yet. */
  mailOnly?: boolean
  /** False keeps mail out of a running turn, as for a person's card queued without steering. */
  mailJoinsTurn?: boolean
  /** Model-step queue boundary while background work keeps the prompt open: `'drain'` drains
   *  a person's queued non-command follow-ups in order; `'hold'` keeps later mail behind them. */
  queueBoundary?: 'drain' | 'hold'
  /** Switching is released: the chat's agent, and whether it owes work, asked only once a card
   *  picked for another agent comes up. While it owes work that card waits unclaimed, and only
   *  other agents' cards, which that work may need, go past it. */
  picks?: JournalQueuePicks
}

export type JournalQueuePicks = { owner: string; owes?: boolean }

// Read only while picks wait. Guarded like the journal's other payload filters, and the same terms
// as the journal_queue_agent_cards index, so later pages visit only agent cards: a malformed
// payload reads as no sender, so it waits like a person's.
const FROM_KIND = QUEUE_CARD_SENDER_KIND_SQL

export type JournalDomainQueuePick =
  | { kind: 'selected'; card: QueuedMessageRow | null; owed?: QueuedMessageOwed }
  | { kind: 'needs-custody'; source: AgentMessageSource }
  /** A card picked for another agent comes next: the host says whether the chat owes work. */
  | { kind: 'needs-owed-work' }

/** Current ordered cards and exact edit holds are selected on one snapshot, a bounded page at a time. */
export function nextJournalDomainQueueCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection,
  pauseHead?: SqliteRow
): JournalDomainQueuePick {
  const { steer, automatic } = selection
  let after: { position: number; messageId: string } | undefined
  let pastUnavailableMail = false
  let pastWaitingPick = false
  let pastHeldCard = false
  /** An earlier card could not join the running turn; later queue-mode follow-ups stay behind it. */
  let pastQueueBarrier = false
  /** An earlier boundary-eligible follow-up is waiting for the model-step boundary; later mail waits behind it. */
  let pastBoundaryQueuedCard = false
  for (;;) {
    const rows = db
      .prepare(`SELECT card.message_id,card.revision,card.state,card.position,card.payload_json,card.item_owner_json,
      ${selection.picks?.owes ? `${FROM_KIND} AS from_kind,` : ''}
      EXISTS(SELECT 1 FROM journal_edit_leases AS lease
        WHERE lease.session_id=card.session_id AND lease.epoch=card.epoch
          AND lease.message_id=card.message_id AND lease.card_revision=card.revision
          AND lease.expires_at>?) AS edit_held
      ${
        pauseHead
          ? `,EXISTS(SELECT 1 FROM journal_queue_clear_members member
        WHERE member.session_id=card.session_id AND member.epoch=card.epoch
          AND member.message_id=card.message_id) AS clear_member`
          : ''
      }
      FROM journal_queue_cards AS card WHERE card.session_id=? AND card.epoch=?
        AND card.state IN ('waiting','returned')
        ${after ? 'AND (card.position,card.message_id)>(?,?)' : ''}
        ${pastWaitingPick ? `AND ${FROM_KIND}='agent'` : ''}
      ORDER BY card.position,card.message_id LIMIT 64`)
      .all(
        selection.now,
        target.sessionId,
        target.epoch,
        ...(after ? [after.position, after.messageId] : [])
      )
    if (rows.length === 0) {
      return { kind: 'selected', card: null }
    }
    const context = readJournalDomainQueuePauseContext(
      db,
      target,
      selection.reopenFloor,
      rows.map((row) => String(row.message_id)),
      selection.releasedMailTurn,
      pauseHead
        ? {
            head: pauseHead,
            clearMembers: new Set(
              rows.filter((row) => row.clear_member).map((row) => String(row.message_id))
            )
          }
        : undefined
    )
    for (const row of rows) {
      // Past a waiting pick, a person's cards wait behind it; other agents' cards (mail, a task's
      // own preamble) may go, since the work the pick waits on can need them. Skipped undecoded,
      // edit hold or not, as later pages are.
      if (pastWaitingPick && row.from_kind !== 'agent') {
        after = { position: Number(row.position), messageId: String(row.message_id) }
        continue
      }
      if (automatic && row.edit_held) {
        return { kind: 'selected', card: null }
      }
      const { card } = readJournalDomainQueueRow(target.sessionId, row, false)
      after = { position: card.position, messageId: card.messageId }
      if (card.state !== 'waiting' || card.holdReason !== null) {
        continue
      }
      const picks = selection.picks
      const pick =
        picks && card.targetSelection && card.targetSelection.agent !== picks.owner
          ? picks
          : undefined
      // A failed turn holds only its own agent's work, and a held card keeps every pick behind it.
      if (queuePauseHoldingInContext(context, card, pick !== undefined && !pastHeldCard)) {
        pastHeldCard = true
        continue
      }
      const mail = orchestrationMailNotice(card.body.from)
      if (pick) {
        if (pick.owes === undefined) {
          return { kind: 'needs-owed-work' }
        }
        if (pick.owes) {
          pastWaitingPick = true
          continue
        }
      }
      // A delayed follow-up may only join the turn its sender checked.
      if (
        steer &&
        card.steerIntoTurnItemId &&
        card.steerIntoTurnItemId !== selection.activeTurnItemId
      ) {
        pastQueueBarrier = true
        continue
      }
      // Only a person's queued follow-up drains mid-turn; tasks and automation turns wait for turn end.
      const boundaryEligible =
        journalDomainAdmittedPersonal(card) &&
        card.body.origin !== 'automation-run' &&
        !selection.mailOnly &&
        !card.body.command &&
        !pastQueueBarrier &&
        !pastHeldCard &&
        !pastUnavailableMail &&
        !pick
      const joinsByBoundary = boundaryEligible && selection.queueBoundary === 'drain'
      const joins =
        card.deliveryMode === 'steer' ||
        (mail && selection.mailJoinsTurn !== false && !pastBoundaryQueuedCard) ||
        joinsByBoundary
      if (steer && (card.body.command || !joins)) {
        pastQueueBarrier = true
        if (boundaryEligible && selection.queueBoundary !== undefined) {
          pastBoundaryQueuedCard = true
        }
        continue
      }
      if (selection.mailOnly && !mail) {
        // A person's card that could go now holds every later card until earlier mail is taken in.
        return { kind: 'selected', card: null }
      }
      if (pastUnavailableMail && mail) {
        continue
      }
      let owed: QueuedMessageOwed | undefined
      if (mail && card.body.from) {
        owed = selection.mail?.find(
          ([sender]) => sender === journalMailSenderKey(card.body.from!)
        )?.[1]
        if (owed === undefined) {
          return { kind: 'needs-custody', source: card.body.from }
        }
        if (owed === 'unavailable') {
          pastUnavailableMail = true
          continue
        }
      }
      return {
        kind: 'selected',
        card: {
          ...card,
          fingerprint: agentSessionSendBodyFingerprint(target.sessionId, card.body)
        },
        owed
      }
    }
    if (rows.length < 64) {
      return { kind: 'selected', card: null }
    }
  }
}

export function selectJournalDomainSubmissionCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: Submission,
  facts: JournalDomainSubmissionFacts,
  savedAt: number,
  stateDirectory: string
): JournalDomainQueueRow | null {
  const { consume, input } = operation
  if (!consume) {
    return null
  }
  if ((input.queuedMessageId ?? consume.messageId) !== consume.messageId) {
    throw new Error(`submission ${input.clientMessageId} names a draft it does not consume`)
  }
  const current = journalDomainQueueRow(db, target, consume.messageId)
  assertQueuedCardConsumable(
    {
      ...consume,
      owed: undefined,
      consumedAs: input.clientMessageId,
      fingerprint: input.payloadFingerprint
    },
    current?.card ?? null
  )
  if (
    consume.attachmentCheck &&
    (!current || !consume.botRetry || !isWriterConflictCard(current.card))
  ) {
    refuseAttachmentRetry()
  }
  if (current && needsWriterProtection(current, consume.botRetry)) {
    if (!consume.botRetry || !current.writerTarget || !consume.attachmentCheck) {
      refuseWriterDestination()
    }
    assertBotWriterRetry(db, target, current, facts, input, savedAt)
    checkAttachmentRetry(db, target, current, stateDirectory, consume.attachmentCheck)
  }
  const owed = consume.owed ? (facts.owed ?? 'unavailable') : 'owed'
  if (owed !== 'owed') {
    throw new QueuedMessageNotOwedError(consume.messageId, owed)
  }
  return current
}
