import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalOperationWindowAnchors } from './journal-domain-operation-window'
import {
  JOURNAL_READER_REPLY_BYTE_LIMIT,
  WINDOW_LIMIT_FAILURE
} from '../sql-reader/journal-sql-reader-reply-limit'
import { shortenedJsonSql } from '../output/journal-stored-json-bounds'
import { JournalWindowNotIndexed, type Send } from './journal-operation-window-sends'
import { JOURNAL_STORED_JSON_BYTES_SQL } from '../output/journal-stored-output'
import {
  APPLY_PATCH_SUCCESS_LINE,
  LANDED_PATCH_OUTPUT_TOOLS
} from '#shared/native-chat/tools/native-chat-edit-normalize'

const HEAD = `json_extract(payload_json,'$.body.output.head')`
const SUCCESS = `'${APPLY_PATCH_SUCCESS_LINE}'`
const AFTER_OUTPUT = `char(10)||'Output:'||char(10)||${SUCCESS}`
const LANDED_PATCH_TOOLS_SQL = [...LANDED_PATCH_OUTPUT_TOOLS].map((name) => `'${name}'`).join(',')
// A command's patch landed only if apply_patch's success line opens its output or follows Codex's
// `Output:` header, as editFilesFromToolPair reads it (or its stored marker recorded that proof);
// that line alone is kept as the proof. Gate on row columns and raw bytes before extracting head.
const LANDED_PATCH_HEAD = `CASE WHEN lifecycle_state IS NOT 'running' AND lifecycle_state IS NOT 'failed'
  AND json_extract(payload_json,'$.body.name') IN (${LANDED_PATCH_TOOLS_SQL})
  AND (
    (octet_length(output_blob) IS NOT NULL
      AND instr(CAST(payload_json AS BLOB),CAST('landedPatch' AS BLOB))>0
      AND json_extract(payload_json,'$.body.output.stored.landedPatch')=1)
    OR (octet_length(output_blob) IS NULL
      AND instr(CAST(payload_json AS BLOB),CAST(${SUCCESS} AS BLOB))>0
      AND (${HEAD}=${SUCCESS} OR substr(${HEAD},1,${APPLY_PATCH_SUCCESS_LINE.length + 1})=${SUCCESS}||char(10)
        OR instr(${HEAD},${AFTER_OUTPUT}||char(10))>0
        OR substr(${HEAD},-${APPLY_PATCH_SUCCESS_LINE.length + 9})=${AFTER_OUTPUT}))
  )
  THEN ${SUCCESS} ELSE '' END`

// A Diff call's patch, and so the files it edited, is its output: that one is kept. The stored
// marker goes too, or decoding would read the saved output back in.
const WITHOUT_TOOL_OUTPUT = `CASE WHEN kind='tool-call' AND json_valid(payload_json)
  AND json_extract(payload_json,'$.body.name') IS NOT 'Diff'
  THEN json_remove(json_replace(payload_json,'$.body.output.head',${LANDED_PATCH_HEAD},
    '$.body.output.truncated',json('true')),'$.body.output.stored','$.body.editPatch')
  ELSE payload_json END`

// A cut stored row comes back as its preview: without the marker, decoding leaves it as is.
const unstored = (json: string) =>
  `json_remove(${json},'$.body.output.stored','$.body.patch.stored')`

const TURN_SHAPE = `AND (kind IN ('message','turn','status') OR turn_scope_kind='unknown')`

// IS NOT keeps rows with no role, such as turn rows.
const WITHOUT_REASONING = `AND (message_role IS NOT 'reasoning' OR turn_scope_kind='unknown')`

// Attribution only inspects root turns and the positions and scopes of the held sends' own rows.
const SEND_TURN_EVIDENCE_ROWS = `FROM (
    SELECT rowid AS evidence_rowid FROM journal_items INDEXED BY journal_items_status_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1 AND sequence>=? AND sequence<?
    UNION ALL
    SELECT journal_items.rowid FROM json_each(?) opener
    CROSS JOIN journal_items ON item_id=opener.value
    WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? ${TURN_SHAPE}
      AND (turn_id IS NULL OR journal_items.root<>1)
  ) CROSS JOIN journal_items ON journal_items.rowid=evidence_rowid`

const EVIDENCE_BY_ROWID = `FROM json_each(?) evidence
  CROSS JOIN journal_items ON journal_items.rowid=evidence.value`

const WINDOW_ORDER = 'ORDER BY sequence,sequence_index,ordinal'

// Rows share one reply: past this total, the largest have their tool output or patch cut.
const WINDOW_BYTES = JOURNAL_READER_REPLY_BYTE_LIMIT / 2
const CUT_ROW_BYTES = 64 * 1024
// Only these carry a tool output or patch to cut; any other row comes back as stored.
const CUTTABLE = `kind IN ('tool-call','diff')`
/** The most rows an indexed-only window, or its look back for the turn ahead, may cover. */
export const INDEXED_ONLY_ROW_CAP = 4096

/**
 * The window's rows from `start`, sized in SQL before any is decoded, as the read projects them:
 * the largest are cut, keeping size and digest, until the rows fit one reply together. Diff calls
 * are cut last, since a cut patch can lose the names of files it edited.
 */
export function readOperationWindowItems(
  scope: JournalSqlScope,
  start: number,
  anchors: Pick<
    JournalOperationWindowAnchors,
    'withoutToolOutput' | 'turnShape' | 'withoutReasoning' | 'indexedOnly'
  >,
  /** Rows before this sequence only; null runs to the head. */
  end: number | null = null,
  submissionItemIds?: readonly string[],
  earlier?: { positions: number[]; items: string[] }
): AgentJournalRenderItem[] {
  const projected = anchors.withoutToolOutput ? WITHOUT_TOOL_OUTPUT : 'payload_json'
  const range = [...scope.prefix, start, end ?? Number.MAX_SAFE_INTEGER] as const
  const windowRows = submissionItemIds
    ? SEND_TURN_EVIDENCE_ROWS
    : `FROM journal_items INDEXED BY journal_items_visible_position
      WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? ${anchors.turnShape ? TURN_SHAPE : ''}
        ${anchors.withoutReasoning ? WITHOUT_REASONING : ''}`
  const windowParams = submissionItemIds
    ? [...range, JSON.stringify(submissionItemIds), ...range]
    : range
  // One ordered set of row ids keeps the earlier evidence under the same reply byte limit.
  const byRowId = submissionItemIds !== undefined || earlier !== undefined
  const candidateRows = !earlier
    ? windowRows
    : `FROM (
    SELECT journal_items.rowid AS selected_id ${windowRows}
    UNION ALL
    SELECT rowid FROM journal_items INDEXED BY journal_items_status_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1
      AND sequence IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT journal_items.rowid FROM json_each(?) prompt CROSS JOIN journal_items ON item_id=prompt.value
    WHERE session_id=? AND epoch=? AND hidden=0 AND sequence<? AND (turn_id IS NULL OR journal_items.root<>1)
      ${anchors.withoutReasoning ? WITHOUT_REASONING : ''} ${anchors.turnShape ? TURN_SHAPE : ''}
  ) CROSS JOIN journal_items ON journal_items.rowid=selected_id`
  const candidateParams = !earlier
    ? windowParams
    : [
        ...windowParams,
        ...scope.prefix,
        JSON.stringify(earlier.positions),
        JSON.stringify(earlier.items),
        ...scope.prefix,
        start
      ]
  // The turn shape is no index's column, so each visible row in range is read to drop it: an
  // indexed-only reader past this many takes no answer, counted on the index alone.
  if (
    anchors.indexedOnly &&
    scope.db
      .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_visible_position
        WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? LIMIT 1 OFFSET ?`)
      .get(...range, INDEXED_ONLY_ROW_CAP)
  ) {
    throw new JournalWindowNotIndexed()
  }
  // Plain sizes cost no parse; only a window past the budget sizes rows as projected. A stored
  // row the projection keeps restores to its text, sized from its marker without reading the blob.
  // octet_length reads a blob's length from the record header, never the blob.
  const sizedRows = scope.db
    .prepare(`SELECT ${byRowId ? 'CAST(journal_items.rowid AS TEXT) AS evidence_id,' : ''}
      item_id, octet_length(payload_json) AS bytes, ${CUTTABLE} AS cuttable,
      CASE WHEN octet_length(output_blob) IS NOT NULL
        AND (json_type(${projected},'$.body.output.stored') IS NOT NULL
          OR json_type(${projected},'$.body.patch.stored') IS NOT NULL)
        THEN ${JOURNAL_STORED_JSON_BYTES_SQL} END AS restored
      ${candidateRows} ${byRowId ? WINDOW_ORDER : ''}`)
    .all(...candidateParams)
  const sizes = sizedRows.map((row) => {
    const restored = row.restored === null ? 0 : Number(row.restored)
    return {
      itemId: String(row.item_id),
      bytes: Number(row.bytes) + restored,
      restored,
      cuttable: Boolean(row.cuttable),
      diff: false
    }
  })
  // Reuse the ordered IDs for subsequent lookups so the sort never has to hold payloads.
  const rows = byRowId ? EVIDENCE_BY_ROWID : candidateRows
  const params = byRowId ? [JSON.stringify(sizedRows.map((row) => row.evidence_id))] : range
  let total = sizes.reduce((sum, row) => sum + row.bytes, 0)
  const large = sizes.filter((row) => row.cuttable && row.bytes > CUT_ROW_BYTES)
  if (total > WINDOW_BYTES && large.length > 0) {
    const measured = new Map(
      scope.db
        .prepare(`SELECT item_id, octet_length(${projected}) AS bytes,
          CASE WHEN kind='tool-call' AND json_valid(payload_json)
            AND json_extract(payload_json,'$.body.name') IS 'Diff' THEN 1 ELSE 0 END AS diff
          FROM journal_items WHERE session_id=? AND epoch=?
            AND item_id IN (SELECT value FROM json_each(?))`)
        .all(...scope.prefix, JSON.stringify(large.map((row) => row.itemId)))
        .map((row) => [String(row.item_id), row])
    )
    for (const row of large) {
      const found = measured.get(row.itemId)
      const bytes = found ? Number(found.bytes) + row.restored : row.bytes
      total += bytes - row.bytes
      row.bytes = bytes
      row.diff = Boolean(found?.diff)
    }
  }
  if (total > WINDOW_BYTES && anchors.withoutToolOutput) {
    // Small tool rows were counted whole, but come back without their output; large ones are measured.
    const largeIds = new Set(large.map((row) => row.itemId))
    total =
      Number(
        scope.db
          .prepare(`SELECT SUM(CASE WHEN item_id NOT IN (SELECT value FROM json_each(?))
          THEN octet_length(${projected}) END) AS bytes ${rows}`)
          .get(JSON.stringify([...largeIds]), ...params)?.bytes ?? 0
      ) + sizes.reduce((sum, row) => sum + (largeIds.has(row.itemId) ? row.bytes : row.restored), 0)
  }
  // A cut row may keep a large input; the window total, not a per-row bound, admits it.
  // Largest first, Diff calls last: their patch names the files they edited. Each cut is
  // counted at the size it actually comes back at, which is whole when nothing could be cut.
  const cutSize = scope.db.prepare(`SELECT octet_length(COALESCE(
      ${shortenedJsonSql(unstored(projected), JOURNAL_READER_REPLY_BYTE_LIMIT)},
      CASE WHEN octet_length(output_blob) IS NOT NULL THEN ${unstored(projected)} END)) AS bytes
    FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`)
  const cut: string[] = []
  for (const row of large.toSorted(
    (a, b) => Number(a.diff) - Number(b.diff) || b.bytes - a.bytes
  )) {
    if (row.bytes > WINDOW_BYTES || (total > WINDOW_BYTES && row.bytes > CUT_ROW_BYTES)) {
      cut.push(row.itemId)
      const shortened = cutSize.get(...scope.prefix, row.itemId)?.bytes
      if (typeof shortened === 'number') {
        total -= row.bytes - shortened
        row.bytes = shortened
      }
    }
  }
  if (total > JOURNAL_READER_REPLY_BYTE_LIMIT) {
    throw new Error(
      `${WINDOW_LIMIT_FAILURE} (${total} bytes after cutting) exceeds ${JOURNAL_READER_REPLY_BYTE_LIMIT} bytes`
    )
  }
  // A cut row whose bulk is not its output or patch comes back whole, within the total above.
  const value = cut.length
    ? `CASE WHEN item_id IN (SELECT value FROM json_each(?))
        THEN COALESCE(${shortenedJsonSql(unstored(projected), JOURNAL_READER_REPLY_BYTE_LIMIT)},
          CASE WHEN octet_length(output_blob) IS NOT NULL THEN ${unstored(projected)} END, ${projected})
        ELSE ${projected} END`
    : projected
  const items = scope.db
    .prepare(`SELECT ${value} AS payload_json${byRowId ? ', evidence.key AS position' : ''}
      ${rows} ${byRowId ? '' : WINDOW_ORDER}`)
    .all(...(cut.length ? [JSON.stringify(cut)] : []), ...params)
  if (!byRowId) {
    return items.map((row) =>
      scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    )
  }
  const decoded: AgentJournalRenderItem[] = []
  for (const row of items) {
    decoded[Number(row.position)] = scope.decode<AgentJournalRenderItem>(
      scope.examined(row).payload_json
    )
  }
  return decoded
}

export function readWindowSubmissions(
  scope: JournalSqlScope,
  sends: readonly Send[]
): AgentJournalSubmission[] {
  if (sends.length < 16) {
    return sends.map((send) => readSend(scope, send.messageId))
  }
  // Drive each lookup from the batch of IDs and decode as we go. Payloads can be large.
  const rows = scope.db.prepare(`SELECT ids.key, send.payload_json
    FROM json_each(?) ids CROSS JOIN journal_submission_attempts send INDEXED BY journal_submission_head
    WHERE send.session_id=+? AND send.epoch=+? AND send.message_id=ids.value AND send.current=1`)
  const result: AgentJournalSubmission[] = []
  const batch = 64
  for (let i = 0; i < sends.length; i += batch) {
    const ids = sends.slice(i, i + batch).map((send) => send.messageId)
    let count = 0
    for (const row of rows.iterate(JSON.stringify(ids), ...scope.prefix)) {
      count += 1
      result[i + Number(row.key)] = scope.decode<AgentJournalSubmission>(
        scope.examined(row).payload_json
      )
    }
    if (count !== ids.length) {
      throw new Error('journal send left between its selector and payload reads')
    }
  }
  return result
}

export function readJoinedSendPositions(
  scope: JournalSqlScope,
  submissions: readonly AgentJournalSubmission[]
): ReadonlyMap<string, number> {
  const joined = submissions.flatMap((send) => (send.answeredInTurn ? [send.clientMessageId] : []))
  if (joined.length === 0) {
    return new Map()
  }
  const rows = scope.db
    .prepare(`SELECT receipt.message_id,receipt.cursor_sequence
    FROM json_each(?) ids CROSS JOIN journal_send_receipts receipt
    WHERE receipt.session_id=+? AND receipt.epoch=+? AND receipt.message_id=ids.value`)
    .all(JSON.stringify(joined), ...scope.prefix)
  return new Map(
    rows.map((row) => {
      const read = scope.examined(row)
      return [String(read.message_id), Number(read.cursor_sequence)]
    })
  )
}

function readSend(scope: JournalSqlScope, messageId: string): AgentJournalSubmission {
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
    .get(...scope.prefix, messageId)
  if (!row) {
    throw new Error('journal send left between its selector and payload reads')
  }
  return scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json)
}
