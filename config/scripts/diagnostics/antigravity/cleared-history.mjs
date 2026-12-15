import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { publishReference } from './cleared-reference.mjs'

// A divider ends one segment. Never infer the old provider ID from today's chat record.
const segments = `
  WITH boundaries AS (
    SELECT c.session_id, c.epoch, i.sequence AS endSequence,
      lag(i.sequence, 1, 0) OVER (PARTITION BY c.session_id ORDER BY i.sequence) AS startSequence
    FROM journal_chat_state c
    JOIN agent_session_records r ON r.session_id = c.session_id
    JOIN journal_items i ON i.session_id = c.session_id AND i.epoch = c.epoch
    WHERE i.hidden = 0 AND i.context_clear = 1
      AND json_extract(r.record_json, '$.provider') = 'antigravity'
      AND json_extract(r.record_json, '$.location.executionHostId') = 'local'
      AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta m
        WHERE m.key = 'journal.forgotten-chat:' || c.session_id)
  )`
const messages = `
  FROM boundaries b JOIN journal_items j
    ON j.session_id = b.session_id AND j.epoch = b.epoch
    AND j.sequence > b.startSequence AND j.sequence < b.endSequence
  WHERE j.hidden = 0 AND j.root = 1 AND j.subagent_row = 0
    AND j.kind = 'message' AND j.message_role IN ('user', 'assistant')`

function list(db) {
  const rows = db.prepare(`${segments}
    SELECT b.session_id AS sessionId, b.epoch, b.endSequence, count(*) AS messages,
      max(json_extract(j.payload_json, '$.observedAt')) AS lastMessageAt
    ${messages}
    GROUP BY b.session_id, b.epoch, b.endSequence ORDER BY lastMessageAt DESC`)
  for (const row of rows.iterate()) {
    console.log(JSON.stringify(row))
  }
}

function* read(db, sessionId, epoch, endSequence) {
  const rows = db.prepare(`${segments}
    SELECT j.item_id, j.message_role, j.payload_json
    ${messages} AND b.session_id = ? AND b.epoch = ? AND b.endSequence = ?
    ORDER BY j.sequence, j.sequence_index, j.ordinal`)
  const tails = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='journal_text_tail'")
    .get()
    ? db.prepare(
        'SELECT text FROM journal_text_tail WHERE session_id=? AND epoch=? AND item_id=? AND seq>? ORDER BY seq'
      )
    : null
  let found = false
  for (const row of rows.iterate(sessionId, epoch, endSequence)) {
    // An unfolded append moves the row's revision to its newest tail; the payload keeps the folded one.
    const { body, observedAt, revision } = JSON.parse(row.payload_json)
    if (body?.kind !== 'message' || body.role !== row.message_role || !Array.isArray(body.blocks)) {
      continue
    }
    const texts = body.blocks
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
    if (tails && body.role === 'assistant' && texts.length === 1) {
      for (const tail of tails.iterate(sessionId, epoch, row.item_id, revision)) {
        texts[0] += tail.text
      }
    }
    if (texts.some(Boolean)) {
      yield { observedAt, role: body.role, text: texts.join('\n') }
      found = true
    }
  }
  if (!found) {
    throw new Error('No visible text for this cleared segment.')
  }
}

const [file, action, session, epoch, end, ...extra] = process.argv.slice(2)
const listing = action === 'list' && session === undefined
const reading =
  (action === 'read' || action === 'reference') &&
  session &&
  epoch &&
  /^[1-9]\d*$/.test(end) &&
  Number.isSafeInteger(Number(end)) &&
  !extra.length
if (!file || (!listing && !reading)) {
  throw new Error(
    'Usage: node cleared-history.mjs <database> list | read | reference <sessionId> <epoch> <endSequence>'
  )
}
const db = new DatabaseSync(resolve(file), { readOnly: true })
try {
  db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; BEGIN')
  if (listing) {
    list(db)
  } else {
    const records = read(db, session, epoch, Number(end))
    if (action === 'reference') {
      console.log(
        JSON.stringify(publishReference(db, resolve(file), [session, epoch, Number(end)], records))
      )
    } else {
      for (const record of records) {
        console.log(JSON.stringify(record))
      }
    }
  }
} finally {
  db.close()
}
