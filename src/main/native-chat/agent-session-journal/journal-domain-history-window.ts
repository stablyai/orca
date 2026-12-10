import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReadRow } from './replay/journal-read-row'
import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS } from './durable-rows/journal-row-schema'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_COMPRESSED_WIRE_VERSION } from './journal-domain-item-wire'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  type HistoryItemForm
} from '../agent-session-wire/publication/history/agent-session-history-page-bounds'
import { BOUNDED_FRAME_ROW_BYTES } from '../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES } from '../agent-session-wire/publication/history/agent-session-item-wire-form'
import { isStructuredAgentSessionStopNote } from '../../../shared/agent-session/view/structured-agent-session-stop-note-identity'
import { readJournalDomainClientForms } from './journal-domain-item-presentation'
import { readJournalDomainStopStates } from './journal-domain-item-display'

export type JournalDomainHistoryHeader = {
  itemId: string
  sequence: number
  sequenceIndex: number
  ordinal: number
  own: boolean
  subagentGroupKey: string | null
  /** Stored size without body reads; retained sources still need exact reader-form admission. */
  bytes: number | null
  /** Stored wire/payload byte length (excluding submissions) for zero-body-read lower bounds. */
  itemBytes?: number
  submissionBytes?: number
  /** Current uncompressed wire row without owner hydration; bounded form keeps raw bytes <= BOUNDED_FRAME_ROW_BYTES. */
  boundedExact?: boolean
}

const KNOWN_WIRE_SIZE_SQL = `(item.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION} OR (item.wire_version=${JOURNAL_COMPRESSED_WIRE_VERSION} AND item.wire_bytes IS NOT NULL))`

/** Requires the item alias; octet_length reads a stored length, never the payload. */
export const JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES = `COALESCE((SELECT octet_length(attempt.payload_json) FROM journal_submission_attempts attempt
    WHERE attempt.session_id=item.session_id AND attempt.epoch=item.epoch
      AND attempt.item_id=item.item_id AND attempt.current=1), 0)`
export const JOURNAL_DOMAIN_HISTORY_ITEM_BYTES = `CASE WHEN ${KNOWN_WIRE_SIZE_SQL}
  THEN COALESCE(item.wire_bytes, octet_length(item.payload_json)) END
  + ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES}`

/** Chooses the page's candidate identities before any body or submission is decoded. */
export function selectJournalDomainHistoryWindow(
  db: Database.Database,
  where: string,
  prefix: readonly [string, string],
  end: number,
  limit: number,
  sources: readonly JournalDomainHistoryHeader[] = [],
  from = -Number.MAX_SAFE_INTEGER
): JournalDomainHistoryHeader[] {
  const headers = [
    ...selectJournalDomainHistoryHeaders(db, where, prefix, from, end, limit),
    ...sources.filter((source) => source.sequence >= from && source.sequence < end)
  ].sort(
    (a, b) => b.sequence - a.sequence || b.sequenceIndex - a.sequenceIndex || b.ordinal - a.ordinal
  )
  const boundary = headers[2 * limit - 1]?.sequence
  return historyWindow(
    boundary === undefined ? headers : headers.filter((header) => header.sequence >= boundary),
    limit
  )
}

/** Newest-first keyset over every scoped row: the existing 2×limit reach also caps sparse-root chats.
 *  An epoch+sequence cursor cannot split a sequence, so the boundary sequence is completed whole. */
function selectJournalDomainHistoryHeaders(
  db: Database.Database,
  where: string,
  prefix: readonly [string, string],
  from: number,
  end: number,
  limit: number
): JournalDomainHistoryHeader[] {
  const columns = `item_id, sequence, sequence_index, ordinal, root, subagent_row, subagent_group_key,
    CASE WHEN ${KNOWN_WIRE_SIZE_SQL} THEN 0 ELSE ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES} END AS submission_bytes,
    COALESCE(CASE WHEN ${KNOWN_WIRE_SIZE_SQL} THEN item.wire_bytes END, octet_length(item.payload_json)) AS item_bytes,
    ${JOURNAL_DOMAIN_HISTORY_ITEM_BYTES} AS bytes,
    CASE WHEN item.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION} AND item.item_owner_json IS NULL AND item.kind IS NOT NULL AND item.kind NOT IN ('tool-call','status') THEN 1 ELSE 0 END AS bounded_exact`
  const select = (extra: string) =>
    db.prepare(
      `SELECT ${columns} FROM journal_items item WHERE ${where} AND ${extra} ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`
    )
  const cap = 2 * limit
  const rows = select('sequence>=? AND sequence<?').all(...prefix, from, end, cap)
  if (rows.length === cap) {
    const boundary = rows.at(-1)!.sequence
    const first = rows.findIndex((row) => row.sequence === boundary)
    // A source lifecycle row creates at most 200 positions; ordinary domain writes create one.
    const group = select('sequence=?').all(
      ...prefix,
      boundary,
      MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS + 1
    )
    if (group.length > MAX_JOURNAL_LIFECYCLE_BATCH_MUTATIONS) {
      throw new Error('journal history exceeds the writer sequence group bound')
    }
    rows.splice(first, rows.length - first, ...group)
  }
  return rows.map((row: SqliteRow) => ({
    itemId: String(row.item_id),
    sequence: Number(row.sequence),
    sequenceIndex: Number(row.sequence_index),
    ordinal: Number(row.ordinal),
    own: row.root === 1 && row.subagent_row === 0,
    subagentGroupKey: row.subagent_group_key === null ? null : String(row.subagent_group_key),
    bytes: row.bytes === null ? null : Number(row.bytes),
    itemBytes: Number(row.item_bytes),
    submissionBytes: Number(row.submission_bytes),
    boundedExact: row.bounded_exact === 1
  }))
}

/** Strict lower bound on an item's wire bytes without reading its body. */
export function minJournalDomainHistoryItemBytes(
  header: JournalDomainHistoryHeader,
  bounded = false
): number {
  const raw = header.itemBytes
  if (raw === undefined) {
    return 0
  }
  if (bounded) {
    const exact =
      header.boundedExact &&
      header.bytes !== null &&
      !isStructuredAgentSessionStopNote(header.itemId)
    return exact && raw <= BOUNDED_FRAME_ROW_BYTES ? raw : 0
  }
  if (header.bytes !== null) {
    return raw
  }
  return isStructuredAgentSessionStopNote(header.itemId) || raw > HISTORY_PAGE_CONTENT_BUDGET_BYTES
    ? 0
    : Math.min(raw, AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES)
}

/** Window by own-agent rows, retaining interleaved subagent work and its whole groups within the candidates. */
function historyWindow(
  headers: readonly JournalDomainHistoryHeader[],
  limit: number
): JournalDomainHistoryHeader[] {
  let own = 0
  for (const group of journalDomainSequenceGroups(headers)) {
    const count = group.filter((header) => header.own).length
    if (count === 0) {
      continue
    }
    own += count
    if (own >= limit) {
      const firstOf = new Map<string, number>()
      for (const header of headers) {
        if (header.subagentGroupKey !== null) {
          firstOf.set(header.subagentGroupKey, header.sequence)
        }
      }
      let whole = group[0]!.sequence
      for (const header of headers) {
        if (header.sequence < whole) {
          break
        }
        if (header.subagentGroupKey !== null) {
          whole = Math.min(whole, firstOf.get(header.subagentGroupKey)!)
        }
      }
      return headers.filter((header) => header.sequence >= whole)
    }
  }
  return [...headers]
}

/** Newest whole groups whose stored sizes fit; a lone first group over `maxItemBytes` is oversized. */
export function admitJournalDomainHistoryGroups(
  window: readonly JournalDomainHistoryHeader[],
  budgetBytes: number,
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  forms: Map<string, HistoryItemForm>,
  maxItemBytes = budgetBytes
): { groups: JournalDomainHistoryHeader[][]; oversized: boolean } {
  const groups: JournalDomainHistoryHeader[][] = []
  let total = 0
  const states = readJournalDomainStopStates(
    db,
    target,
    window.filter((header) => header.bytes === null).map((header) => header.itemId)
  )
  for (const group of journalDomainSequenceGroups(window)) {
    if (groups.length > 0) {
      const minBytes = group.reduce(
        (sum, h) =>
          sum + (h.bytes ?? minJournalDomainHistoryItemBytes(h) + (h.submissionBytes ?? 0)),
        0
      )
      if (total + minBytes > budgetBytes) {
        break
      }
    }
    const current = readJournalDomainClientForms(
      db,
      target,
      group.filter((header) => header.bytes === null).map((header) => header.itemId),
      new Map(),
      states
    )
    const bytes = group.reduce(
      (sum, header) =>
        sum + (header.bytes ?? current.get(header.itemId)!.bytes + (header.submissionBytes ?? 0)),
      0
    )
    if (groups.length > 0 && total + bytes > budgetBytes) {
      break
    }
    for (const [id, form] of current) {
      forms.set(id, form)
    }
    groups.push(group)
    total += bytes
    if (bytes > maxItemBytes) {
      return { groups, oversized: true }
    }
    if (total >= budgetBytes) {
      break
    }
  }
  return { groups, oversized: false }
}

/** Newest group first; each group keeps render order. */
export function* journalDomainSequenceGroups<T extends { sequence: number }>(
  rows: readonly T[]
): Generator<T[]> {
  let group: T[] = []
  for (const row of rows) {
    if (group.length > 0 && row.sequence !== group[0]!.sequence) {
      yield group.toReversed()
      group = []
    }
    group.push(row)
  }
  if (group.length > 0) {
    yield group.toReversed()
  }
}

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
        CASE WHEN ${KNOWN_WIRE_SIZE_SQL} THEN 0
        ELSE ${JOURNAL_DOMAIN_HISTORY_SUBMISSION_BYTES} END AS submission_bytes FROM json_each(?) wanted
        CROSS JOIN journal_items item
        WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value AND item.hidden=0${ownAgent ? ' AND item.root=1' : ''}`)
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
