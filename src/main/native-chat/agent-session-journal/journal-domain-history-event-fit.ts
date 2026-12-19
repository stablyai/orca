import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReadRow } from './replay/journal-read-row'
import type Database from '../../sqlite/sync-database'
import type { HistoryItemForm } from '../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { readJournalDomainClientForms } from './journal-domain-item-presentation'
import { readJournalDomainStopStates } from './journal-domain-item-display'
import {
  JOURNAL_DOMAIN_HISTORY_ITEM_BYTES,
  JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES,
  JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL
} from './journal-domain-history-window'

/** The longest event prefix whose touched rows' stored sizes fit, so excluded bodies are never read. */
export function fittingJournalDomainEventCount(
  db: Database.Database,
  head: { sessionId: string; epoch: string },
  rows: readonly JournalReadRow[],
  budgetBytes: number,
  forms: Map<string, HistoryItemForm>,
  ownAgent = false
): { limit: number; states: ReadonlyMap<string, unknown>; orderedIds: string[] } {
  const touched = rows.map((row) =>
    row.kind === 'outcome'
      ? [...row.itemIds, ...row.submissionIds.map(agentJournalSubmissionKey)]
      : []
  )
  const sizes = new Map(
    db
      .prepare(`SELECT item.item_id, item.sequence, item.sequence_index, item.ordinal, ${JOURNAL_DOMAIN_HISTORY_ITEM_BYTES} AS bytes,
        CASE WHEN ${JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL} THEN 0
        ELSE ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES} END AS submission_bytes FROM json_each(?) wanted
        CROSS JOIN journal_items item
        WHERE item.session_id=+? AND item.epoch=+? AND item.item_id=wanted.value AND item.hidden=0${ownAgent ? ' AND item.root=1' : ''}`)
      .all(JSON.stringify([...new Set(touched.flat())]), head.sessionId, head.epoch)
      .map((row) => [String(row.item_id), row])
  )
  const states = readJournalDomainStopStates(
    db,
    head,
    [...sizes].filter(([, row]) => row.bytes === null).map(([id]) => id)
  )
  const counted = new Set<string>()
  let total = 0
  let count = 0
  for (const ids of touched) {
    const fresh = [...new Set(ids)].filter((id) => !counted.has(id))
    const current = readJournalDomainClientForms(
      db,
      head,
      fresh.filter((id) => sizes.get(id)?.bytes === null),
      new Map(),
      states
    )
    const bytes = fresh.reduce((sum, id) => {
      const row = sizes.get(id)
      const size = !row
        ? 0
        : row.bytes === null
          ? current.get(id)!.bytes + Number(row.submission_bytes)
          : Number(row.bytes)
      return sum + size
    }, 0)
    if (count > 0 && total + bytes > budgetBytes) {
      break
    }
    for (const [id, form] of current) {
      forms.set(id, form)
    }
    for (const id of fresh) {
      counted.add(id)
    }
    total += bytes
    count += 1
  }
  return {
    limit: Math.max(count, 1),
    states,
    orderedIds: [...sizes]
      .sort(
        ([, a], [, b]) =>
          Number(a.sequence) - Number(b.sequence) ||
          Number(a.sequence_index) - Number(b.sequence_index) ||
          Number(a.ordinal) - Number(b.ordinal)
      )
      .map(([id]) => id)
  }
}
