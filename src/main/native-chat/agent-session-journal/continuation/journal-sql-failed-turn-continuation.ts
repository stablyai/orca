import { agentTurnVerdict } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '#shared/agent-session/requests/structured-agent-session-command-entry'
import { isStructuredAgentSessionNonRequestRow } from '#shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalSubmissionReturnedToCard } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { hasPendingJournalSubmission } from '../status/journal-sql-usage-limit-lookup'
import {
  unsentContinueTag,
  usageLimitContinueTag
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'

const FAILED: ReadonlySet<string> = new Set(['failure'])
const FAILED_OR_STOPPED: ReadonlySet<string> = new Set(['failure', 'interruption', 'cancellation'])

/** True when `turnItemId` is the newest root turn, ended in failure, and nothing was sent after it.
 *  Anchors at `turnItemId` and scans only strictly newer rows so older child turns never pay O(N). */
export function isJournalSqlLatestFailedTurn(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor = 0,
  stopped = false
): boolean {
  if (hasPendingJournalSubmission(state, floor)) {
    return false
  }
  const row = state.scope.db
    .prepare(
      `SELECT sequence, sequence_index, ordinal, root, hidden, turn_id
       FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`
    )
    .get(...state.scope.prefix, turnItemId)
  if (
    !row ||
    Number(row.hidden) !== 0 ||
    Number(row.root) !== 1 ||
    row.turn_id === null ||
    Number(row.sequence) <= floor
  ) {
    return false
  }
  const target = state.displayed(turnItemId)
  const lifecycle = target ? readAgentJournalTurn(target.body) : null
  if (
    !target ||
    !lifecycle ||
    !(stopped ? FAILED_OR_STOPPED : FAILED).has(
      agentTurnVerdict({
        state: lifecycle.state,
        outcome: readAgentJournalTurnOutcome(lifecycle)
      }) ?? ''
    )
  ) {
    return false
  }
  const commands = commandTurnsByBody((id) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  })
  if (isStructuredAgentSessionNonRequestRow(target, commands)) {
    return false
  }
  const after = {
    sequence: Number(row.sequence),
    sequenceIndex: Number(row.sequence_index),
    ordinal: Number(row.ordinal)
  }
  let cursor = after
  for (;;) {
    const newerTurns = state.scope.db
      .prepare(
        `SELECT item_id, sequence, sequence_index, ordinal
         FROM journal_items INDEXED BY journal_items_status_turn
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL
           AND (sequence,sequence_index,ordinal)>(?,?,?)
         ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT 8`
      )
      .all(...state.scope.prefix, cursor.sequence, cursor.sequenceIndex, cursor.ordinal)
    for (const next of newerTurns) {
      cursor = {
        sequence: Number(next.sequence),
        sequenceIndex: Number(next.sequence_index),
        ordinal: Number(next.ordinal)
      }
      const item = state.displayed(String(next.item_id))
      if (
        item &&
        (!item.turnScope || item.turnScope.kind === 'thread') &&
        !isStructuredAgentSessionNonRequestRow(item, commands) &&
        readAgentJournalTurn(item.body)
      ) {
        return false
      }
    }
    if (newerTurns.length < 8) {
      break
    }
  }
  for (const { item } of state.select({ kind: 'users', after, floor })) {
    const send =
      item.body.kind === 'message' && item.body.role === 'user'
        ? state.inputForItem(item.itemId)
        : undefined
    const returned = send !== undefined && agentJournalSubmissionReturnedToCard(send)
    // A fallback move of this turn whose agent never started leaves the turn the latest.
    const unsentMove =
      stopped &&
      send !== undefined &&
      unsentContinueTag(send) === usageLimitContinueTag({ turnItemId, resetsAt: undefined })
    if (!isStructuredAgentSessionNonRequestRow(item, commands) && !returned && !unsentMove) {
      return false
    }
  }
  return true
}
