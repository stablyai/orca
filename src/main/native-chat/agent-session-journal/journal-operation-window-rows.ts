import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from './journal-sql-scope'
import type {
  JournalOperationWindow,
  JournalOperationWindowAnchors
} from './journal-domain-operation-window'
import { readSlackAnswerPresentation } from './connector-replies/journal-slack-answer-presentation'
import { SLACK_ANSWER_MAX_BYTES } from '../../../shared/connectors/slack-answer-presentation'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from './journal-sql-reader-reply-limit'
import { shortenedJsonSql } from './journal-stored-json-bounds'
import { JournalWindowNotIndexed } from './journal-operation-window-sends'

// A Diff call's patch, and so the files it edited, is its output: that one is kept. The stored
// marker goes too, or decoding would read the saved output back in.
const WITHOUT_TOOL_OUTPUT = `CASE WHEN kind='tool-call' AND json_valid(payload_json)
  AND json_extract(payload_json,'$.body.name') IS NOT 'Diff'
  THEN json_remove(json_replace(payload_json,'$.body.output.head','','$.body.output.truncated',json('true')),
    '$.body.output.stored')
  ELSE payload_json END`

const TURN_SHAPE = `AND (kind IN ('message','turn','status') OR turn_scope_kind='unknown')`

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
  anchors: Pick<JournalOperationWindowAnchors, 'withoutToolOutput' | 'turnShape' | 'indexedOnly'>,
  /** Rows before this sequence only; null runs to the head. */
  end: number | null = null,
  slackAnswers?: JournalOperationWindow['slackAnswers']
): AgentJournalRenderItem[] {
  const projected = anchors.withoutToolOutput ? WITHOUT_TOOL_OUTPUT : 'payload_json'
  const rows = `FROM journal_items INDEXED BY journal_items_visible_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? ${anchors.turnShape ? TURN_SHAPE : ''}`
  const range = [start, end ?? Number.MAX_SAFE_INTEGER] as const
  // The turn shape is no index's column, so each visible row in range is read to drop it: an
  // indexed-only reader past this many takes no answer, counted on the index alone.
  if (
    anchors.indexedOnly &&
    scope.db
      .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_visible_position
        WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? LIMIT 1 OFFSET ?`)
      .get(...scope.prefix, ...range, INDEXED_ONLY_ROW_CAP)
  ) {
    throw new JournalWindowNotIndexed()
  }
  const answerJson = `(SELECT presentation_json FROM journal_slack_answer_presentations p
    WHERE p.session_id=journal_items.session_id AND p.epoch=journal_items.epoch
      AND p.turn_item_id=journal_items.item_id)`
  // The entry contains a key and either the parsed answer or the unreadable marker.
  const answerSize = slackAnswers
    ? `, CASE WHEN slack_answer_prepared=1 THEN octet_length(json_quote(item_id)) + 4
        + COALESCE(MIN(octet_length(${answerJson}), ${SLACK_ANSWER_MAX_BYTES}), 4)
        ELSE 0 END AS answer_bytes`
    : ''
  // Plain sizes cost no parse; only a window past the budget sizes rows as projected.
  const measuredSizes = scope.db
    .prepare(`SELECT item_id, octet_length(payload_json) AS bytes, ${CUTTABLE} AS cuttable
      ${answerSize} ${rows}`)
    .all(...scope.prefix, ...range)
  const answerBytes = slackAnswers
    ? measuredSizes.reduce((sum, row) => sum + Number(row.answer_bytes), 0)
    : 0
  const sizes = measuredSizes.map((row) => ({
    itemId: String(row.item_id),
    bytes: Number(row.bytes),
    cuttable: Boolean(row.cuttable),
    diff: false
  }))
  let total = sizes.reduce((sum, row) => sum + row.bytes, answerBytes)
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
      total += Number(found?.bytes ?? row.bytes) - row.bytes
      row.bytes = Number(found?.bytes ?? row.bytes)
      row.diff = Boolean(found?.diff)
    }
  }
  if (total > WINDOW_BYTES && anchors.withoutToolOutput) {
    // Small tool rows were counted whole, but come back without their output; large ones are measured.
    total =
      Number(
        scope.db
          .prepare(`SELECT SUM(CASE WHEN octet_length(payload_json)<=${CUT_ROW_BYTES}
          OR NOT ${CUTTABLE} THEN octet_length(${projected}) END) AS bytes ${rows}`)
          .get(...scope.prefix, ...range)?.bytes ?? 0
      ) + large.reduce((sum, row) => sum + row.bytes, answerBytes)
  }
  // A cut row may keep a large input; the window total, not a per-row bound, admits it.
  // Largest first, Diff calls last: their patch names the files they edited. Each cut is
  // counted at the size it actually comes back at, which is whole when nothing could be cut.
  const cutSize = scope.db
    .prepare(`SELECT octet_length(${shortenedJsonSql(projected, JOURNAL_READER_REPLY_BYTE_LIMIT)}) AS bytes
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
      `journal operation window (${total} bytes after cutting) exceeds ${JOURNAL_READER_REPLY_BYTE_LIMIT} bytes`
    )
  }
  // A cut row whose bulk is not its output or patch comes back whole, within the total above.
  const value = cut.length
    ? `CASE WHEN item_id IN (SELECT value FROM json_each(?))
        THEN COALESCE(${shortenedJsonSql(projected, JOURNAL_READER_REPLY_BYTE_LIMIT)}, ${projected}) ELSE ${projected} END`
    : projected
  const answerColumns = slackAnswers
    ? `,item_id,slack_answer_prepared,
      CASE WHEN slack_answer_prepared=1 THEN ${answerJson} END AS slack_answer_json`
    : ''
  return scope.db
    .prepare(
      `SELECT ${value} AS payload_json${answerColumns} ${rows} ORDER BY sequence,sequence_index,ordinal`
    )
    .all(...(cut.length ? [JSON.stringify(cut)] : []), ...scope.prefix, ...range)
    .map((row) => {
      if (slackAnswers && row.slack_answer_prepared === 1) {
        slackAnswers.push([
          String(row.item_id),
          readSlackAnswerPresentation(row.slack_answer_json) ?? null
        ])
      }
      return scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    })
}
