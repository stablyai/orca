import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReadRow } from '../replay/journal-read-row'
import type Database from '../../../sqlite/sync-database'
import type { HistoryItemForm } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { readJournalDomainClientForms } from '../items/journal-domain-item-presentation'
import { readJournalDomainStopStates } from '../items/journal-domain-item-display'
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
  // Set insertion order gives each event a range containing only IDs first seen in that event.
  const seen = new Set<string>()
  const eventEnds = rows.map((row) => {
    if (row.kind === 'outcome') {
      const touched = row.submissionIds.length
        ? [...row.itemIds, ...row.submissionIds.map(agentJournalSubmissionKey)]
        : row.itemIds
      for (let index = 0; index < touched.length; index += 1) {
        seen.add(touched[index]!)
      }
    }
    return seen.size
  })
  const ids = [...seen]
  const sizes = new Map(
    db
      .prepare(`SELECT item.item_id, item.sequence, item.sequence_index, item.ordinal, ${JOURNAL_DOMAIN_HISTORY_ITEM_BYTES} AS bytes,
        CASE WHEN ${JOURNAL_DOMAIN_KNOWN_WIRE_SIZE_SQL} THEN 0
        ELSE ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES} END AS submission_bytes FROM json_each(?) wanted
        CROSS JOIN journal_items item
        WHERE item.session_id=+? AND item.epoch=+? AND item.item_id=wanted.value AND item.hidden=0${ownAgent ? ' AND item.root=1' : ''}`)
      .all(JSON.stringify(ids), head.sessionId, head.epoch)
      .map((row) => [String(row.item_id), row])
  )
  const unknownIds = [...sizes].filter(([, row]) => row.bytes === null).map(([id]) => id)
  const states = readJournalDomainStopStates(db, head, unknownIds)
  let total = 0
  let count = 0
  let start = 0
  for (let event = 0; event < eventEnds.length; event += 1) {
    const end = eventEnds[event] ?? start
    const legacy =
      unknownIds.length > 0 && end > start
        ? ids.slice(start, end).filter((id) => sizes.get(id)?.bytes === null)
        : undefined
    const current = legacy?.length
      ? readJournalDomainClientForms(db, head, legacy, new Map(), states)
      : undefined
    let bytes = 0
    for (let index = start; index < end; index += 1) {
      const id = ids[index]!
      const row = sizes.get(id)
      if (row?.bytes === null) {
        bytes += current!.get(id)!.bytes + Number(row.submission_bytes)
      } else if (row) {
        bytes += Number(row.bytes)
      }
    }
    if (count > 0 && total + bytes > budgetBytes) {
      break
    }
    if (current) {
      for (const [id, form] of current) {
        forms.set(id, form)
      }
    }
    start = end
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
