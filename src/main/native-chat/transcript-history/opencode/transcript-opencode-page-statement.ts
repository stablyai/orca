import type SyncDatabase from '../../../sqlite/sync-database'
import { zcodeTranscriptOrder } from '../../../ai-vault/scanners/zcode/session-scanner-zcode-order'
import { zcodeVisibleMessageFilter } from '../../../ai-vault/scanners/zcode/session-scanner-zcode-visibility'
import { OPENCODE_TRANSCRIPT_MAX_ROW_BYTES } from './transcript-opencode-part-blocks'

export function openCodePageStatement(
  db: SyncDatabase,
  agent: 'opencode' | 'zcode',
  ranked: boolean,
  findOrder: boolean
): SyncDatabase.Statement {
  const orderColumn = ranked ? 'ordered.transcript_order' : 'm.rowid'
  const ordered = ranked
    ? `WITH ordered AS (
    SELECT m.rowid AS storage_rowid, ROW_NUMBER() OVER (
      ORDER BY ${zcodeTranscriptOrder(db, 'zcode', 'message', 'm', 'ASC')}
    ) AS transcript_order FROM message m WHERE session_id = ?
  )`
    : ''
  // Always bind an upper bound: batching advances it mid-page; MAX_SAFE_INTEGER starts at newest.
  const fields = `m.id, m.time_created, m.time_updated, CASE WHEN length(CAST(m.data AS BLOB)) <= ${OPENCODE_TRANSCRIPT_MAX_ROW_BYTES} THEN m.data ELSE NULL END AS data`
  return db.prepare(
    findOrder
      ? `SELECT m.rowid AS message_rowid, json_extract(ids.value,'$[1]') AS transcript_order, ${fields}
      FROM json_each(?) ids CROSS JOIN message m
      WHERE m.rowid=json_extract(ids.value,'$[0]') AND m.session_id=?
      ${zcodeVisibleMessageFilter('zcode')} ORDER BY ids.key DESC`
      : `${ordered} SELECT m.rowid AS message_rowid, ${orderColumn} AS transcript_order, ${fields}
       FROM message m ${ranked ? 'JOIN ordered ON ordered.storage_rowid = m.rowid' : ''}
       WHERE m.session_id = ? AND ${orderColumn} < ${ranked ? 'COALESCE((SELECT transcript_order FROM ordered WHERE storage_rowid = ?), 9007199254740991)' : '?'} ${zcodeVisibleMessageFilter(agent)}
       ORDER BY ${orderColumn} DESC
       LIMIT ?`
  )
}
