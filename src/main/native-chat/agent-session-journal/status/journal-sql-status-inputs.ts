import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'

import { journalDomainLatestSteerId } from './journal-domain-status-inputs'

const PAGE = 128

type InputCandidate = { id: string; ordinal: number }

function* inputCandidates(
  state: JournalSqlStatusContext,
  start: number,
  floor: number,
  seeds: readonly AgentJournalSubmission[]
): Iterable<InputCandidate> {
  for (const { clientMessageId: id } of seeds) {
    yield { id, ordinal: state.inputOrdinal(id) }
  }

  const { scope } = state
  const prompts = scope.db
    .prepare(`SELECT s.message_id,s.ordinal
    FROM journal_items i JOIN journal_submission_attempts s
      ON s.session_id=i.session_id AND s.epoch=i.epoch AND s.current=1 AND s.item_id=i.item_id
    WHERE i.session_id=? AND i.epoch=? AND i.hidden=0 AND i.prompt=1 AND i.sequence>? AND s.ordinal>=?
    ORDER BY i.sequence,i.sequence_index,i.ordinal`)
    .iterate(...scope.prefix, floor, start)
  for (const row of prompts) {
    scope.examined(row)
    yield { id: String(row.message_id), ordinal: Number(row.ordinal) }
  }

  let after = ''
  for (;;) {
    const rows = scope.db
      .prepare(`SELECT steer_turn_item_id FROM journal_submission_attempts
      WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id IS NOT NULL
      AND steer_turn_item_id>? GROUP BY steer_turn_item_id ORDER BY steer_turn_item_id LIMIT ?`)
      .all(...scope.prefix, after, PAGE)
    for (const row of rows) {
      scope.examined(row)
      const item = scope.db
        .prepare(`SELECT 1 FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
        .get(...scope.prefix, String(row.steer_turn_item_id))
      if (!item) {
        continue
      }
      scope.examined(item)
      const id = journalDomainLatestSteerId(scope, String(row.steer_turn_item_id))
      if (id !== undefined) {
        yield { id, ordinal: state.inputOrdinal(id) }
      }
    }
    const last = rows.at(-1)
    if (rows.length < PAGE || !last) {
      return
    }
    after = String(last.steer_turn_item_id)
  }
}

function firstInputItem(state: JournalSqlStatusContext, id: string, floor: number): boolean {
  const native = state.displayed(agentJournalSubmissionKey(id))
  const providerId = native ? undefined : state.submission(id)?.providerItemId
  const item = native ?? (providerId ? state.displayed(providerId) : null)
  return !!(
    item &&
    item.sequence > floor &&
    item.body.kind === 'message' &&
    item.body.role === 'user' &&
    isRootAgentJournalItem(item) &&
    item.body.command === undefined
  )
}

/** Seeds retain provider fallback; historical associations contribute only their native item. */
export function readJournalSqlFirstInputId(
  state: JournalSqlStatusContext,
  start: number,
  floor: number,
  seeds: readonly AgentJournalSubmission[]
): string | null {
  if (start >= state.submissionCount) {
    return null
  }

  const seen = new Set<string>()
  const later: InputCandidate[] = []
  for (const candidate of inputCandidates(state, start, floor, seeds)) {
    const { id, ordinal } = candidate
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    // Nothing can precede start. Resolve ties in the same seed, prompt, steer order as the stable sort.
    if (ordinal === start && firstInputItem(state, id, floor)) {
      return id
    }
    if (ordinal > start) {
      later.push(candidate)
    }
  }
  later.sort((a, b) => a.ordinal - b.ordinal)
  return later.find(({ id }) => firstInputItem(state, id, floor))?.id ?? null
}
