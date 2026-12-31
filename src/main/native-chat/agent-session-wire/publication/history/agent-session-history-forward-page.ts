import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSnapshot } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalReadSince } from '../../../agent-session-journal/journal-store-contracts'
import type { JournalOutcomeReadRow } from '../../../agent-session-journal/replay/journal-read-row'
import { projectJournalBatch } from './agent-session-journal-batch'
import { buildAgentSessionHistoryPage } from './agent-session-history-page-result'
import {
  historyContentBytes,
  type HistoryReader,
  measureHistoryItem,
  oversizedHistoryItem,
  submissionBytesByItemId
} from './agent-session-history-page-bounds'

export type JournalChangesSince =
  | Exclude<JournalReadSince, { ok: true }>
  | { ok: true; rows: JournalOutcomeReadRow[]; through: number; cursor: AgentJournalCursor }

export type JournalForwardHistorySource = {
  readSince: (cursor: AgentJournalCursor, limit?: number) => JournalChangesSince
  reset: (
    reset: Extract<AgentSessionHistoryResult, { ok: false }>['reset']
  ) => AgentSessionHistoryResult
}

/** One page of the changes after a cursor, shrunk to whole events that fit the budget. */
export function readAgentSessionForwardHistory(
  source: JournalForwardHistorySource,
  snapshot: AgentJournalSnapshot,
  cursor: AgentJournalCursor | undefined,
  limit: number,
  reader: Pick<HistoryReader, 'form' | 'budgetBytes'>,
  readSnapshot: (ids: Set<string>) => AgentJournalSnapshot
): AgentSessionHistoryResult {
  if (!cursor) {
    // Why: forward paging replays rows after a position; without one there is
    // nothing to be after, and silently serving the tail would hand the client
    // a page it cannot place.
    return source.reset('cursor_ahead')
  }
  // One lookahead determines hasNewer without rereading the whole remaining journal.
  const since = source.readSince(cursor, limit + 1)
  if (!since.ok) {
    return source.reset(since.reset)
  }
  const project = (window: typeof since.rows) => {
    const batch = projectJournalBatch(window, readSnapshot)
    const submissionBytes = submissionBytesByItemId(batch.submissions)
    const items = batch.items.map(reader.form)
    const contentBytes = historyContentBytes(items, batch.removedItemIds, submissionBytes)
    return { ...batch, items, submissionBytes, contentBytes }
  }
  // Shrink the row window; clipping items after advancing the cursor would permanently lose revisions.
  let rows = since.rows.slice(0, limit)
  let projected = project(rows)
  while (rows.length > 1 && projected.contentBytes > reader.budgetBytes) {
    rows = rows.slice(0, Math.ceil(rows.length / 2))
    projected = project(rows)
  }
  const { submissions, removedItemIds, submissionBytes } = projected
  let { items, contentBytes } = projected
  if (contentBytes > reader.budgetBytes) {
    items = items.map((formed) => {
      const bytes = formed.bytes + (submissionBytes.get(formed.item.itemId) ?? 0)
      return bytes > reader.budgetBytes
        ? measureHistoryItem(oversizedHistoryItem(formed.item))
        : formed
    })
    contentBytes = historyContentBytes(items, removedItemIds, submissionBytes)
  }
  if (contentBytes > reader.budgetBytes) {
    // A single row's semantic payload — in practice a pre-bounding oversized
    // removal id — can never fit any page, and truncating a removal id would
    // break the client's keying. A bounded tail replaces the client's state
    // wholesale, which applies the removal without carrying the id, and the
    // client resumes from the live cursor past this row.
    return source.reset('cursor_compacted')
  }
  const hasNewer = since.rows.length > rows.length
  // A complete read moves past trailing writes that saved nothing. `through` cannot run ahead of
  // `snapshot`: each write commits and adopts its state in one synchronous step on the write lane.
  const lastSequence = hasNewer ? (rows.at(-1)?.seq ?? cursor.sequence) : since.through
  return {
    ok: true,
    page: buildAgentSessionHistoryPage({
      snapshot,
      submissions,
      direction: 'after',
      items: items.map(({ item }) => item),
      removedItemIds,
      hasOlder: cursor.sequence > 0,
      hasNewer,
      fallbackCursor: cursor,
      nextCursor: { epoch: cursor.epoch, sequence: lastSequence }
    })
  }
}
