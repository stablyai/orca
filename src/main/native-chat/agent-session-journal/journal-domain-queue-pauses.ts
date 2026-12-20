import type Database from '../../sqlite/sync-database'
import type {
  JournalQueuePauseMarks,
  JournalQueueReopenCause,
  JournalReopenFloor
} from './queued-messages/queued-message-pause-marks'
import {
  createQueuePauseContext,
  failedQueueTurnSequence,
  type QueuePauseContext,
  type QueuePauseFacts
} from './queued-messages/queued-message-pause'
import { JOURNAL_SQL_ACCEPTED_INPUT_COLUMNS } from './journal-sql-accepted-inputs'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { readJournalDomainQueueFailure } from './journal-domain-queue-failures'
import { invalidateJournalDomainQueue } from './journal-domain-queue-revision'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import {
  readJournalSqlTurnUsageLimit,
  readJournalSqlUsageLimitCut
} from './journal-sql-status-cuts'
import { USAGE_LIMIT_CONTINUE_CHAIN_LIMIT } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  usageLimitCutMailHoldReleased,
  type JournalUsageLimitMailHoldFacts
} from './queued-messages/usage-limit-mail-hold-facts'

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
  snapshot?: { head: SqliteRow; clearMembers: ReadonlySet<string> },
  usageLimitMailHold?: JournalUsageLimitMailHoldFacts | null
): QueuePauseContext {
  const prefix = [target.sessionId, target.epoch] as const
  const head =
    snapshot?.head ??
    db
      .prepare(`SELECT queue_latest_stop_json, queue_manual_stop_json,
    queue_resumed_sequence, queue_reopened_sequence, queue_held_sequence,
    queue_restart_released_sequence, queue_clear_sequence,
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
      ...accepted,
      latestPersonAcceptedTurnSequence: accepted.latestPersonAcceptedSequence,
      failedAt,
      ...(failedQueueTurnSequence(failedAt, marks.resumedSequence) && turnItemId !== null
        ? failedTurnLimitFacts(db, target, turnItemId, commandTurn, usageLimitMailHold)
        : {}),
      reopenFloor
    },
    clearMembers
  )
}

/** A failed turn holds mail at its own usage limit. Auto-continue skips command turns and resumes the
 *  chat's cut, so a command turn that hit a usage limit holds mail only while the chat's cut stands. */
function failedTurnLimitFacts(
  db: Database.Database,
  target: Target,
  turnItemId: string,
  commandTurn: boolean,
  usageLimitMailHold?: JournalUsageLimitMailHoldFacts | null
): Pick<QueuePauseFacts, 'failedAtUsageLimit' | 'limitAwaitsContinue'> {
  const status = new JournalSqlStatusContext(
    new JournalSqlScope(db, target.sessionId, target.epoch)
  )
  const limit = readJournalSqlTurnUsageLimit(status, turnItemId)
  if (!limit) {
    return { failedAtUsageLimit: false, limitAwaitsContinue: false }
  }
  if (!commandTurn) {
    if (!usageLimitMailHold || usageLimitMailHold.blockedTurnItemId === turnItemId) {
      return { failedAtUsageLimit: true, limitAwaitsContinue: true }
    }
    if (usageLimitMailHold.releasedTurnItemId === turnItemId) {
      return { failedAtUsageLimit: true, limitAwaitsContinue: false }
    }
  }
  const cut = readJournalSqlUsageLimitCut(status)
  if (commandTurn) {
    const released =
      cut !== null &&
      usageLimitCutMailHoldReleased(cut, usageLimitMailHold, USAGE_LIMIT_CONTINUE_CHAIN_LIMIT)
    return { failedAtUsageLimit: true, limitAwaitsContinue: cut !== null && !released }
  }
  const displayed = cut?.turnItemId === turnItemId ? null : status.displayed(turnItemId)
  const turn = displayed ? readAgentJournalTurn(displayed.body) : null
  const effectiveCut =
    cut?.turnItemId === turnItemId
      ? cut
      : {
          turnItemId,
          ...limit,
          chain: 0,
          turnEndedAt: turn?.completedAt ?? displayed?.recoveredAt
        }
  return {
    failedAtUsageLimit: true,
    limitAwaitsContinue: !usageLimitCutMailHoldReleased(
      effectiveCut,
      usageLimitMailHold,
      USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
    )
  }
}

/** The command appends its own reopen event before the admission event. Every cause raises the
 *  reopen boundary, which older builds read; a close or split also raises the held one, which a
 *  restart release never lifts. */
export function writeJournalDomainQueueReopenMark(
  db: Database.Database,
  target: Target,
  sequence: number,
  since: number,
  cause: JournalQueueReopenCause
): void {
  if (!db.isTransaction) {
    throw new Error('journal queue reopen requires its writer transaction')
  }
  const start = since > 0 && since <= sequence ? since : sequence
  const held = cause === 'restart' ? 0 : start
  const changed = db
    .prepare(`UPDATE journal_chat_state
    SET queue_reopened_sequence=MAX(queue_reopened_sequence,?),
      queue_held_sequence=MAX(queue_held_sequence,?) WHERE session_id=? AND epoch=?`)
    .run(start, held, target.sessionId, target.epoch)
  if (Number(changed.changes) !== 1) {
    throw new Error('journal queue reopen targets a retired chat epoch')
  }
  invalidateJournalDomainQueue(db, target, sequence)
}
