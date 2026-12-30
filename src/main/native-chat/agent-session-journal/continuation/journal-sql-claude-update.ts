import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { newestJournalDomainTurnOrClear } from '../history/journal-sql-item-reads'
import { readJournalDomainQueueStopState } from '../queued-messages/journal-domain-queue-pauses'
import { journalDomainQueueRow } from '../journal-domain-queue-rows'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import { journalQueueStopHolds } from '../queued-messages/queued-message-pause-marks'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { isJournalSqlLatestFailedTurn } from './journal-sql-failed-turn-continuation'
import { hasPendingJournalSubmission } from './journal-sql-continuation-boundary'

export type ClaudeUpdateTarget = {
  submission: AgentJournalSubmission
  turnItemId?: string
  returnedCard?: QueuedMessageRow
  minimum: string
}

export function claudeUpdateTarget(scope: JournalSqlScope): ClaudeUpdateTarget | null {
  const { db, prefix } = scope
  const stop = readJournalDomainQueueStopState(db, scope)
  const waiting = db
    .prepare(`SELECT 1 FROM journal_queue_cards WHERE session_id=? AND epoch=? AND state='waiting'`)
    .get(...prefix)
  const row = db
    .prepare(`SELECT payload_json, admitted_personal FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 ORDER BY ordinal DESC LIMIT 1`)
    .get(...prefix)
  const stopped = journalQueueStopHolds(stop.marks, stop.latestAcceptedTurnSequence)
  if (stopped || waiting || !row?.admitted_personal) {
    return null
  }
  const submission = scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json)
  const state = new JournalSqlStatusContext(scope)
  const floor = state.contextFloor()
  const { queuedMessageId } = submission
  const card = queuedMessageId ? journalDomainQueueRow(db, scope, queuedMessageId)?.card : undefined
  if (card?.body.origin || (floor && (submission.acceptedSequence ?? 0) <= floor)) {
    return null
  }
  if (submission.dispatchState === 'rejected') {
    const cli = readAgentSessionFailureFact(submission.rejection)?.cliTooOld
    return cli?.agent === 'claude' &&
      cli.minVersion &&
      (!queuedMessageId || card?.state === 'returned') &&
      !state.runningTurn() &&
      !hasPendingJournalSubmission(state, floor)
      ? { submission, returnedCard: card, minimum: cli.minVersion }
      : null
  }
  const turn = newestJournalDomainTurnOrClear(db, prefix)
  if (
    !turn ||
    submission.dispatchState !== 'accepted' ||
    !isJournalSqlLatestFailedTurn(state, turn.itemId, floor)
  ) {
    return null
  }
  const failure = db
    .prepare(`SELECT json_extract(payload_json,'$.body.failure.cliTooOld.minVersion') AS minimum
    FROM journal_items INDEXED BY journal_items_stop_turn WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
    AND kind='status' AND turn_item_id=? AND json_extract(payload_json,'$.body.failure.cliTooOld.agent')='claude' LIMIT 1`)
    .get(...prefix, turn.itemId)
  return typeof failure?.minimum === 'string'
    ? { submission, turnItemId: turn.itemId, minimum: failure.minimum }
    : null
}
