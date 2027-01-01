import {
  isOrchestrationMessage,
  type AgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type Database from '../../../sqlite/sync-database'
import type {
  JournalQueuePauseMarks,
  JournalReopenFloor,
  ReleasedLimit
} from './queued-message-pause-marks'
import {
  createQueuePauseContext,
  failureHoldsMail,
  failedQueueTurnSequence,
  roomPostWaits,
  type QueuePauseContext,
  type QueuePauseFacts
} from './queued-message-pause'
import { usageLimitWaitEnds } from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { JOURNAL_SQL_ACCEPTED_INPUT_COLUMNS } from '../submissions/journal-sql-accepted-inputs'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { readJournalDomainQueueFailure } from './journal-domain-queue-failures'
import { writeJournalDomainQueueReopenMark } from './journal-domain-queue-reopen-mark'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { hasPendingJournalSubmission } from '../status/journal-sql-usage-limit-lookup'
import {
  readJournalSqlTurnUsageLimit,
  readJournalSqlUsageLimitCut
} from '../journal-sql-status-cuts'

type Target = { sessionId: string; epoch: string }

/** Reads only stop/acceptance head fields without scanning failed-turn usage-limit status rows. */
export function readJournalDomainQueueStopState(
  db: Database.Database,
  target: Target
): {
  marks: JournalQueuePauseMarks
  latestAcceptedTurnSequence: number
  latestPersonAcceptedTurnSequence: number
} {
  const head = db
    .prepare(`SELECT queue_latest_stop_json, queue_manual_stop_json, queue_resumed_sequence,
    ${JOURNAL_SQL_ACCEPTED_INPUT_COLUMNS}
    FROM journal_chat_state head WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('journal queue pause targets a retired chat epoch')
  }
  return {
    marks: {
      latestStop:
        head.queue_latest_stop_json === null
          ? null
          : JSON.parse(String(head.queue_latest_stop_json)),
      ...(head.queue_manual_stop_json === null
        ? {}
        : { manualStop: JSON.parse(String(head.queue_manual_stop_json)) }),
      resumedSequence: Number(head.queue_resumed_sequence),
      reopenedSequence: 0
    },
    latestAcceptedTurnSequence: Number(head.latest_accepted ?? 0),
    latestPersonAcceptedTurnSequence: Number(head.latest_person_accepted ?? 0)
  }
}

/** Clear membership is selected only for the caller's bounded current-card page. */
export function readJournalDomainQueuePauseContext(
  db: Database.Database,
  target: Target,
  reopenFloor: JournalReopenFloor | null,
  messageIds: readonly string[],
  releasedMailTurn?: ReleasedLimit,
  snapshot?: { head: SqliteRow; clearMembers: ReadonlySet<string> }
): QueuePauseContext {
  const prefix = [target.sessionId, target.epoch] as const
  const head =
    snapshot?.head ??
    db
      .prepare(`SELECT queue_latest_stop_json, queue_manual_stop_json,
    queue_resumed_sequence, queue_reopened_sequence, queue_held_sequence,queue_mail_held_sequence,
    queue_lost_held_json,queue_restart_released_sequence, queue_clear_sequence,
    queue_clear_operation_id, queue_clear_lifted, ${JOURNAL_SQL_ACCEPTED_INPUT_COLUMNS}
    FROM journal_chat_state head
    WHERE session_id=? AND epoch=?`)
      .get(...prefix)
  if (!head) {
    throw new Error('journal queue pause targets a retired chat epoch')
  }
  const marks: JournalQueuePauseMarks = {
    latestStop:
      head.queue_latest_stop_json === null ? null : JSON.parse(String(head.queue_latest_stop_json)),
    ...(head.queue_manual_stop_json === null
      ? {}
      : { manualStop: JSON.parse(String(head.queue_manual_stop_json)) }),
    resumedSequence: Number(head.queue_resumed_sequence),
    reopenedSequence: Number(head.queue_reopened_sequence),
    // A snapshot head from an older reader may lack the hold columns.
    heldSequence: Number(head.queue_held_sequence ?? 0),
    restartReleasedSequence: Number(head.queue_restart_released_sequence ?? 0),
    ...(head.queue_clear_operation_id === null
      ? {}
      : {
          cleared: {
            sequence: Number(head.queue_clear_sequence),
            operationId: String(head.queue_clear_operation_id),
            messageIds: [],
            ...(head.queue_clear_lifted ? { lifted: true as const } : {})
          }
        })
  }
  const clearMembers =
    snapshot?.clearMembers ??
    new Set(
      db
        .prepare(`SELECT member.message_id FROM json_each(?) wanted
    CROSS JOIN journal_queue_clear_members member WHERE member.session_id=? AND member.epoch=?
      AND member.message_id=wanted.value`)
        .all(JSON.stringify(messageIds), ...prefix)
        .map((row) => String(row.message_id))
    )
  const accepted = {
    latestAcceptedTurnSequence: Number(head.latest_accepted ?? 0),
    latestPersonAcceptedSequence: Number(head.latest_person_accepted ?? 0)
  }
  const { failedAt, turnItemId, commandTurn } = readJournalDomainQueueFailure(db, target)
  return createQueuePauseContext(
    {
      epoch: target.epoch,
      marks,
      clearDivider: marks.cleared
        ? new JournalSqlStatusContext(new JournalSqlScope(db, ...prefix)).contextFloor()
        : 0,
      ...accepted,
      mailHeldSequence: Number(head.queue_mail_held_sequence ?? 0),
      ...(head.queue_lost_held_json
        ? { lostHeld: JSON.parse(String(head.queue_lost_held_json)) }
        : {}),
      latestPersonAcceptedTurnSequence: accepted.latestPersonAcceptedSequence,
      failedAt,
      ...(failedQueueTurnSequence(failedAt, marks.resumedSequence) && turnItemId !== null
        ? failedTurnLimitFacts(db, target, turnItemId, commandTurn, releasedMailTurn)
        : {}),
      roomSeat: isBotGroupMemberSession(target.sessionId),
      reopenFloor
    },
    clearMembers
  )
}

const releasesSend = (
  releasedMailTurn: ReleasedLimit | undefined,
  body: { from?: AgentMessageSource; origin?: string }
) =>
  isOrchestrationMessage(body.from) ||
  (body.origin === 'automation-run' && !releasedMailTurn?.mailOnly)

/** A failed turn holds mail at its own usage limit. Auto-continue skips command turns and resumes the
 *  chat's cut, so a command turn that hit a usage limit holds mail only while the chat's cut stands. */
function failedTurnLimitFacts(
  db: Database.Database,
  target: Target,
  turnItemId: string,
  commandTurn: boolean,
  releasedMailTurn?: ReleasedLimit
): Pick<QueuePauseFacts, 'failedAtUsageLimit' | 'limitAwaitsContinue' | 'limitCarriesOn'> & {
  released?: true
  eventsRun?: true
} {
  const status = new JournalSqlStatusContext(
    new JournalSqlScope(db, target.sessionId, target.epoch)
  )
  const limit = readJournalSqlTurnUsageLimit(status, turnItemId)
  if (!limit) {
    return { failedAtUsageLimit: false, limitAwaitsContinue: false }
  }
  const seat = isBotGroupMemberSession(target.sessionId)
  const cut = commandTurn || seat ? readJournalSqlUsageLimitCut(status) : null
  const turn = releasedMailTurn?.turnItemId
  // A command may have hit a later limit than the request the host released.
  const released = commandTurn
    ? !!cut && cut.turnItemId === turn && cut.resetsAt === limit.resetsAt
    : turnItemId === turn
  return {
    failedAtUsageLimit: true,
    limitAwaitsContinue: !released && (!commandTurn || !!cut),
    limitCarriesOn: cut?.resetsAt !== undefined || (seat && hasPendingJournalSubmission(status, 0)),
    ...(released
      ? { released: true, ...(!releasedMailTurn?.mailOnly ? { eventsRun: true } : {}) }
      : {})
  }
}

/** An accepted mail or Task turn lifts the failure. Keep earlier personal drafts held until a person continues. */
export function protectDraftsOnOrchestrationRelease(
  db: Database.Database,
  target: Target,
  sequence: number,
  { releasedMailTurn }: { releasedMailTurn?: ReleasedLimit },
  body: { from?: AgentMessageSource; origin?: string }
): void {
  if (!releasedMailTurn || !releasesSend(releasedMailTurn, body)) {
    return
  }
  const { failedAt, turnItemId, commandTurn } = readJournalDomainQueueFailure(db, target)
  if (
    turnItemId &&
    failedQueueTurnSequence(
      failedAt,
      readJournalDomainQueueStopState(db, target).marks.resumedSequence
    ) &&
    failedTurnLimitFacts(db, target, turnItemId, commandTurn, releasedMailTurn).released
  ) {
    // Earlier readers require an explicit personal flag to keep legacy drafts held after mail.
    db.prepare(`UPDATE journal_queue_cards INDEXED BY journal_queue_order
      SET payload_json=json_set(payload_json,'$.unattended',json('false'))
      WHERE session_id=? AND epoch=? AND state IN ('waiting','returned')
        AND json_type(payload_json,'$.unattended') IS NULL AND json_type(payload_json,'$.body.from') IS NULL`).run(
      target.sessionId,
      target.epoch
    )
    writeJournalDomainQueueReopenMark(db, target, sequence, sequence, 'mail')
  }
}

export function extendDraftMailHold(
  db: Database.Database,
  target: Target,
  card: { unattended?: boolean; body: { from?: AgentMessageSource } },
  sequence: number
): void {
  if (card.unattended || card.body.from) {
    return
  }
  const head = db
    .prepare(`SELECT queue_held_sequence FROM journal_chat_state head
      WHERE session_id=? AND epoch=? AND queue_held_sequence>queue_resumed_sequence
        AND queue_held_sequence=queue_mail_held_sequence AND queue_held_sequence=queue_reopened_sequence
        AND NOT EXISTS (SELECT 1 FROM journal_submission_attempts attempt
          WHERE attempt.session_id=head.session_id AND attempt.epoch=head.epoch
            AND dispatch_state='accepted' AND admitted_personal=1 AND accepted_sequence>=queue_held_sequence)`)
    .get(target.sessionId, target.epoch)
  if (!head) {
    return
  }
  const { failedAt } = readJournalDomainQueueFailure(db, target)
  if (failedAt && Number(head.queue_held_sequence) >= failedAt) {
    card.unattended = false
    writeJournalDomainQueueReopenMark(db, target, sequence, sequence, 'mail')
  }
}

/** The host's release lets only mail and Tasks past a usage-limited turn. */
export function journalFailureHoldsSend(
  db: Database.Database,
  target: Target,
  facts: { reopenFloor?: JournalReopenFloor | null; releasedMailTurn?: ReleasedLimit },
  body: { from?: AgentMessageSource; origin?: string }
): boolean {
  const released = releasesSend(facts.releasedMailTurn, body)
    ? facts
    : { reopenFloor: facts.reopenFloor }
  if (!journalFailureHoldsMail(db, target, released)) {
    return false
  }
  if (body.origin !== 'automation-run') {
    return true
  }
  return usageLimitWaitEnds(
    readJournalSqlUsageLimitCut(
      new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch))
    )
  )
}

export function journalFailureHoldsMail(
  db: Database.Database,
  target: Target,
  facts: { reopenFloor?: JournalReopenFloor | null; releasedMailTurn?: ReleasedLimit }
): boolean {
  return readJournalDomainQueuePauseContext(
    db,
    target,
    facts.reopenFloor ?? null,
    [],
    facts.releasedMailTurn
  ).pauses.some(failureHoldsMail)
}

/** Whether a group seat's new post waits behind an answer Orca is about to carry on. */
export function journalRoomPostWaits(
  db: Database.Database,
  target: Target,
  facts: { reopenFloor?: JournalReopenFloor | null; releasedMailTurn?: ReleasedLimit }
): boolean {
  return (
    isBotGroupMemberSession(target.sessionId) &&
    roomPostWaits(
      readJournalDomainQueuePauseContext(
        db,
        target,
        facts.reopenFloor ?? null,
        [],
        facts.releasedMailTurn
      )
    )
  )
}
