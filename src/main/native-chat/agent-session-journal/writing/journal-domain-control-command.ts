import { JOURNAL_STOP_EVENT_ITEM_ID } from '../context-epochs/journal-stop-and-resume-rows'
import type Database from '../../../sqlite/sync-database'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentTurnVerdict } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { JournalWriterOperation } from './journal-writer-command'
import type { JournalWriterCoordinate } from '../journal-writer-effects'
import type { JournalStopSettleFact } from './journal-writer-host-facts'
import type { JournalAppendResult, JournalStopAcceptance } from '../journal-store-contracts'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import {
  foldJournalQueuePauseMark,
  journalManualStop,
  journalQueueReopenBoundary,
  type JournalQueuePauseMarks,
  type JournalReopenFloor
} from '../queued-messages/queued-message-pause-marks'
import { journalRowBase } from './journal-row-builders'
import { assertJournalFence } from './journal-write-guards'
import type { JournalDomainSubmissionCommit } from '../submissions/journal-domain-submission-records'
import type { JournalDomainInputCoordinate } from '../input-order/journal-domain-input-commit'
import { applyJournalDomainInputRecovery } from '../input-order/journal-domain-input-recovery'
import { withdrawStopTakenBackReplies } from '../connector-replies/journal-connector-stop-withdrawal'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { observeJournalDomainInputStop } from '../input-order/journal-domain-input-ends'
import { writeJournalDomainQueueReopenMark } from '../queued-messages/journal-domain-queue-reopen-mark'
import {
  journalDomainQueueAwaitsReopen,
  readJournalDomainQueuePauseState
} from '../queued-messages/journal-domain-queue-reads'
import { appendJournalSqlEvent } from '../maintenance/journal-sql-event-tail'
import { restoreJournalSqlFailure } from '../journal-sql-failure'
import { invalidateJournalDomainQueue } from '../queued-messages/journal-domain-queue-revision'
import { STOP_WITHDRAWAL } from '../queued-messages/journal-unsent-send-hold'
import { queueWaitingPersonalSteers } from '../stops/journal-domain-stop-steers'
import { readJournalDomainVisibleItem } from '../items/journal-domain-visible-item'
import {
  journalDomainEditLeaseDeadline,
  retireJournalDomainEditHolds
} from '../queued-messages/journal-domain-edit-leases'

type Target = { sessionId: string; epoch: string }

type JournalDomainControlOperation = Extract<
  JournalWriterOperation,
  {
    kind:
      | 'stop'
      | 'stop-accept'
      | 'queue-resume'
      | 'queue-reopen'
      | 'queue-reopen-mark'
      | 'shutdown-cut'
  }
>

type JournalDomainControlValue =
  | AgentJournalCursor
  | JournalStopAcceptance
  | JournalAppendResult
  | number
  | null

/** Coordinates are physical; an empty list means the legacy no-op bound no receipt. */
type JournalDomainControlCommit = Omit<
  JournalDomainSubmissionCommit<JournalDomainControlValue>,
  'coordinates'
> & { coordinates: JournalWriterCoordinate[] }

/** Decides each control mark against current head rows at its writer position. */
export function applyJournalDomainControlCommand(
  db: Database.Database,
  target: Target,
  operation: JournalDomainControlOperation,
  facts: {
    stopSettle?: JournalStopSettleFact
    reopenFloor?: JournalReopenFloor | null
    releasedMailTurn?: string
  },
  savedAt: number
): JournalDomainControlCommit {
  if (!db.isTransaction) {
    throw new Error('journal control command requires its writer transaction')
  }
  const head = db
    .prepare(`SELECT last_sequence, highest_fence FROM journal_chat_state
    WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('journal control command targets a retired chat epoch')
  }
  const result: JournalDomainControlCommit = {
    cursor: { epoch: target.epoch, sequence: Number(head.last_sequence) },
    value: null,
    coordinates: [],
    items: [],
    removedItemIds: [],
    receipts: [],
    cards: [],
    inputChanged: false
  }
  if (operation.kind === 'shutdown-cut') {
    return appendShutdownCut(db, target, operation.input, facts, savedAt, result)
  }
  // Nothing awaits reopening: no mark, event or receipt row.
  if (operation.kind === 'queue-reopen-mark' && !journalDomainQueueAwaitsReopen(db, target)) {
    return result
  }
  assertJournalFence(operation.fence, Number(head.highest_fence))
  switch (operation.kind) {
    case 'stop':
      result.value = writeMark({
        db,
        target,
        fence: operation.fence,
        savedAt,
        result,
        write: (sequence) =>
          writeStop(db, target, sequence, operation.fence, { ...operation.event, at: savedAt })
      })
      return result
    case 'stop-accept':
      return acceptStop(db, target, operation, savedAt, result)
    case 'queue-resume':
      if (operation.onlyRestarted) {
        const { context, pauses } = readJournalDomainQueuePauseState(
          db,
          target,
          facts.reopenFloor ?? null,
          undefined,
          facts.releasedMailTurn
        )
        const active = pauses.filter((pause) => !pause.released)
        const { epoch, marks, reopenFloor } = context
        const reopen = journalQueueReopenBoundary(epoch, marks, reopenFloor)
        const closed = journalQueueReopenBoundary(
          epoch,
          { ...marks, restartReleasedSequence: Infinity },
          reopenFloor
        )
        // Close, mail, split and lost-conversation holds ignore queue_restart_released_sequence.
        const hasReleasableRestart =
          reopen > closed &&
          active.some((pause) => pause.reason === 'restarted' && !pause.lostConversation)
        const blockedByOtherPause =
          !isBotGroupMemberSession(target.sessionId) &&
          active.some((pause) => pause.reason !== 'restarted')
        if (!hasReleasableRestart || blockedByOtherPause) {
          return result
        }
      }
      result.value = writeMark({
        db,
        target,
        fence: operation.fence,
        savedAt,
        result,
        write: (sequence) => {
          const mark = operation.onlyRestarted
            ? 'queue_restart_released_sequence'
            : 'queue_resumed_sequence'
          db.prepare(`UPDATE journal_chat_state SET ${mark}=?
          WHERE session_id=? AND epoch=?`).run(sequence, target.sessionId, target.epoch)
          if (operation.resumeInterrupted) {
            return db
              .prepare(`UPDATE journal_queue_cards INDEXED BY journal_queue_order
                SET payload_json=json_set(payload_json,'$.returnedReason',NULL,'$.returnedRejection',NULL)
                WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting'
                  AND json_extract(payload_json,'$.returnedRejection.kind')='hostRestarted'
                RETURNING message_id`)
              .all(target.sessionId, target.epoch)
              .map((row) => String(row.message_id))
          }
          return []
        }
      })
      return result
    case 'queue-reopen':
    case 'queue-reopen-mark': {
      const { since, cause } = operation
      const cursor = writeMark({
        db,
        target,
        fence: operation.fence,
        savedAt,
        result,
        write: (sequence) =>
          writeJournalDomainQueueReopenMark(db, target, sequence, since ?? sequence, cause)
      })
      result.value = operation.kind === 'queue-reopen' ? cursor : (since ?? cursor.sequence)
      return result
    }
  }
}

/** Withdrawals and the Stop share one rollback: a failed acceptance interrupts nothing. */
function acceptStop(
  db: Database.Database,
  target: Target,
  operation: Extract<JournalDomainControlOperation, { kind: 'stop-accept' }>,
  savedAt: number,
  result: JournalDomainControlCommit
): JournalDomainControlCommit {
  const turnId = operation.event.turnId ?? operation.liveTurnId
  const withdrawals = applyJournalDomainInputRecovery(
    db,
    target,
    { kind: 'queued-reject', fence: operation.fence, rejection: STOP_WITHDRAWAL },
    {},
    savedAt
  )
  const { value: settled, coordinates, ...publication } = withdrawals
  if ('failure' in settled) {
    throw restoreJournalSqlFailure(settled.failure)
  }
  Object.assign(result, publication)
  result.coordinates.push(...coordinates.map((position) => physicalCoordinate(position)))
  const event: JournalStopEvent = {
    ...operation.event,
    ...(turnId !== null ? { turnId } : {}),
    at: savedAt
  }
  const withdrawn = Array.isArray(settled.value) ? settled.value : []
  const mark = writeMark({
    db,
    target,
    fence: operation.fence,
    savedAt,
    result,
    write: (sequence) => {
      writeStop(db, target, sequence, operation.fence, event)
      const cards = withdrawStopTakenBackReplies(db, target, withdrawn, savedAt, {
        covers: operation.coversConnectorFollowUps === true
      })
      cards.push(...queueWaitingPersonalSteers(db, target))
      const ids = new Set(cards.map((card) => card.messageId))
      // A card the Stop's own withdrawal returned is published once, as the Stop left it.
      result.cards = [...result.cards.filter((card) => !ids.has(card.messageId)), ...cards]
      if (retireJournalDomainEditHolds(db, target, [...ids])) {
        result.editDeadline = journalDomainEditLeaseDeadline(db, target, savedAt)
      }
      return [...ids]
    }
  })
  result.value = { mark, withdrawn, turnId }
  return result
}

type HeadMark = {
  db: Database.Database
  target: Target
  fence: number
  savedAt: number
  result: JournalDomainControlCommit
  /** Returns the cards it changed. */
  write: (sequence: number) => readonly string[] | void
}

/** One event-only head mark; the receipt binds this command's last coordinate. */
function writeMark({ db, target, fence, savedAt, result, write }: HeadMark): AgentJournalCursor {
  const sequence = result.cursor.sequence + 1
  const cards = write(sequence) ?? []
  invalidateJournalDomainQueue(db, target, sequence)
  appendJournalSqlEvent(
    db,
    target,
    sequence,
    savedAt,
    { items: [], submissions: [], cards: [...cards] },
    { fence, observedAt: savedAt }
  )
  result.cursor = { epoch: target.epoch, sequence }
  result.coordinates.push({ kind: 'tombstone', epoch: target.epoch, seq: sequence })
  result.inputChanged = true
  return result.cursor
}

/** Saved marks only; the host's unsaved settle overlay never reaches the head. */
function writeStop(
  db: Database.Database,
  target: Target,
  sequence: number,
  fence: number,
  event: JournalStopEvent
): void {
  const head = db
    .prepare(`SELECT queue_latest_stop_json, queue_manual_stop_json FROM journal_chat_state
    WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)!
  const marks: JournalQueuePauseMarks = {
    latestStop:
      head.queue_latest_stop_json === null ? null : JSON.parse(String(head.queue_latest_stop_json)),
    resumedSequence: 0,
    reopenedSequence: 0
  }
  // An older layout's manual Stop is materialized before this write, as the format-3 writer does.
  const stop: JournalQueuePauseMarks['latestStop'] =
    head.queue_manual_stop_json === null
      ? journalManualStop(marks)
      : JSON.parse(String(head.queue_manual_stop_json))
  marks.manualStop = stop && {
    sequence: stop.sequence,
    event: { ...stop.event, reason: 'user-stop' }
  }
  foldJournalQueuePauseMark(marks, {
    kind: 'tombstone',
    itemId: JOURNAL_STOP_EVENT_ITEM_ID,
    revision: 1,
    stopEvent: event,
    ...journalRowBase(target.epoch, sequence, fence, event.at)
  })
  db.prepare(`UPDATE journal_chat_state SET queue_latest_stop_json=?, queue_manual_stop_json=?
    WHERE session_id=? AND epoch=?`).run(
    JSON.stringify(marks.latestStop),
    JSON.stringify(marks.manualStop),
    target.sessionId,
    target.epoch
  )
  observeJournalDomainInputStop({
    db,
    target,
    sourceItemKey: JOURNAL_STOP_EVENT_ITEM_ID,
    sequence,
    fence,
    event
  })
}

/** Quit explains only a presented interrupted turn; an existing cut writes nothing. */
function appendShutdownCut(
  db: Database.Database,
  target: Target,
  input: Extract<JournalDomainControlOperation, { kind: 'shutdown-cut' }>['input'],
  facts: { stopSettle?: JournalStopSettleFact },
  savedAt: number,
  result: JournalDomainControlCommit
): JournalDomainControlCommit {
  const itemId = agentJournalItemKey(input.identity)
  const turn = readAgentJournalTurn(
    readJournalDomainVisibleItem(db, target, input.turnItemId)?.body
  )
  if (
    readJournalDomainVisibleItem(db, target, itemId) ||
    !turn ||
    agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) }) !==
      'interruption'
  ) {
    return result
  }
  const written = applyJournalDomainItem(
    db,
    target,
    {
      kind: 'item',
      identity: input.identity,
      body: input.body,
      options: { fence: input.fence, turnScope: { kind: 'turn', turnItemId: input.turnItemId } }
    },
    savedAt,
    facts.stopSettle
  )
  const { outcome: _outcome, publicCursor: _public, ...publication } = written
  Object.assign(result, publication)
  const item = written.items.find((entry) => entry.itemId === itemId) ?? written.items[0]!
  result.coordinates.push({ kind: 'item', epoch: target.epoch, seq: written.cursor.sequence })
  result.value = { cursor: written.cursor, itemId, revision: item.revision }
  return result
}

function physicalCoordinate(position: JournalDomainInputCoordinate): JournalWriterCoordinate {
  return {
    kind:
      position.kind === 'queue-reopen'
        ? 'tombstone'
        : position.kind === 'command-settle'
          ? 'lifecycle-batch'
          : position.kind,
    epoch: position.cursor.epoch,
    seq: position.cursor.sequence
  }
}
