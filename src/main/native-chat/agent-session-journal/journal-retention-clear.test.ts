import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import {
  JOURNAL_DOMAIN_SCHEMA_VERSION,
  migrateJournalDomainSchema
} from './database/journal-domain-migrations'
import { runJournalTransaction } from './database/journal-database'
import {
  clearJournalRetentionFieldsPage,
  JOURNAL_RETENTION_CLEAR_COMPLETED_AT,
  JOURNAL_RETENTION_CLEAR_CURSOR,
  JOURNAL_RETENTION_CLEAR_INTERVAL_MS
} from './journal-retention-clear'

const DAY_MS = 24 * 60 * 60_000
const NOW = 1_800_000_000_000
const IDLE_BEFORE = NOW - 30 * DAY_MS

const IDLE_SESSION = { sessionId: 'idle-chat', epoch: 'epoch-a', lastActivityAt: NOW - 40 * DAY_MS }
const BUSY_SESSION = { sessionId: 'busy-chat', epoch: 'epoch-b', lastActivityAt: NOW - DAY_MS }

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
})

function openMemoryDb() {
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)
  for (const { sessionId, epoch, lastActivityAt } of [IDLE_SESSION, BUSY_SESSION]) {
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,last_activity_at)
      VALUES(?,?,?,100,1,?)`
    ).run(sessionId, 'workspace-1', epoch, lastActivityAt)
  }
  expect(Number(db.pragma('user_version', { simple: true }))).toBe(JOURNAL_DOMAIN_SCHEMA_VERSION)
  return db
}

type SeededRow = {
  itemId: string
  sessionId: string
  kind?: string
  messageRole?: string
  turnMarker?: number
  producerAgentId?: string
  payloadBytes?: number
  outputBytes?: number
  wireBlobBytes?: number
  outlineBytes?: number
  placementBytes?: number
  /** payload carries a stored-output marker, so output_blob is the text's only copy. */
  storedOutput?: boolean
}

function insertRow(db: Database.Database, row: SeededRow): void {
  const body = row.storedOutput
    ? { kind: 'status', output: { head: '', byteLength: 1024, stored: { truncated: true } } }
    : { kind: 'status', text: 'kept' }
  db.prepare(
    `INSERT INTO journal_items(
      session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
      hidden,root,kind,message_role,turn_marker,producer_agent_id,
      payload_json,wire_version,wire_bytes,wire_json,outline_source_json,placement_json,output_blob,wire_blob
    ) VALUES(?,?,?,?,1,?,0,1,0,1,?,?,?,?,?,-1,NULL,NULL,?,?,?,?)`
  ).run(
    row.sessionId,
    row.sessionId === IDLE_SESSION.sessionId ? IDLE_SESSION.epoch : BUSY_SESSION.epoch,
    row.itemId,
    row.itemId.length,
    row.itemId.length,
    row.kind ?? 'tool-call',
    row.messageRole ?? null,
    row.turnMarker ?? 0,
    row.producerAgentId ?? null,
    // The oversized row stores a >512 KiB payload; every other row stores a canonical item.
    row.payloadBytes ? 'x'.repeat(row.payloadBytes) : JSON.stringify({
      itemId: row.itemId,
      revision: 1,
      sequence: 1,
      body
    }),
    row.outlineBytes ? 'o'.repeat(row.outlineBytes) : null,
    row.placementBytes ? 'p'.repeat(row.placementBytes) : null,
    row.outputBytes ? Buffer.alloc(row.outputBytes, 1) : null,
    row.wireBlobBytes ? Buffer.alloc(row.wireBlobBytes, 2) : null
  )
}

function seedRows(db: Database.Database): void {
  runJournalTransaction(db, () => {
    // Idle chat: heavy tool row loses output/wire/outline; placement always stays.
    insertRow(db, {
      itemId: 'idle-tool',
      sessionId: IDLE_SESSION.sessionId,
      outputBytes: 4096,
      wireBlobBytes: 2048,
      outlineBytes: 512,
      placementBytes: 256
    })
    // Idle chat: stored-output row keeps output_blob — the payload head is empty.
    insertRow(db, {
      itemId: 'idle-stored',
      sessionId: IDLE_SESSION.sessionId,
      outputBytes: 4096,
      wireBlobBytes: 2048,
      outlineBytes: 512,
      storedOutput: true
    })
    // Idle chat: root user message keeps outline_source_json (the outline reader selects it).
    insertRow(db, {
      itemId: 'idle-message',
      sessionId: IDLE_SESSION.sessionId,
      kind: 'message',
      messageRole: 'user',
      outputBytes: 64,
      outlineBytes: 32,
      placementBytes: 48
    })
    // Idle chat: turn marker keeps outline_source_json.
    insertRow(db, {
      itemId: 'idle-turn',
      sessionId: IDLE_SESSION.sessionId,
      kind: 'turn',
      turnMarker: 1,
      outputBytes: 16,
      outlineBytes: 24,
      placementBytes: 24
    })
    // Idle chat: a row whose complete record exceeds the rewrite cap is skipped.
    insertRow(db, {
      itemId: 'idle-oversized',
      sessionId: IDLE_SESSION.sessionId,
      payloadBytes: 600 * 1024,
      outputBytes: 4096
    })
    // Busy chat: nothing clears while it stays in use.
    insertRow(db, {
      itemId: 'busy-tool',
      sessionId: BUSY_SESSION.sessionId,
      outputBytes: 4096,
      wireBlobBytes: 2048,
      outlineBytes: 512,
      placementBytes: 256
    })
    // Already-cleared row: cheap skip on the next pass.
    insertRow(db, {
      itemId: 'idle-clean',
      sessionId: IDLE_SESSION.sessionId
    })
  })
}

function columns(db: Database.Database, itemId: string) {
  return db
    .prepare(
      `SELECT payload_json IS NOT NULL AS payload, output_blob IS NOT NULL AS output,
        wire_blob IS NOT NULL AS wire_blob, outline_source_json IS NOT NULL AS outline,
        placement_json IS NOT NULL AS placement FROM journal_items WHERE item_id=?`
    )
    .get(itemId)!
}

function metaValue(db: Database.Database, key: string): number | null {
  const row = db.prepare('SELECT value FROM agent_session_store_meta WHERE key=?').get(key)
  return row ? Number(row.value) : null
}

/** Runs pages until the pass completes, accumulating counters so page splits cannot skew totals. */
function runFullPass(db: Database.Database, now: number, idleBefore: number) {
  let page = clearJournalRetentionFieldsPage(db, { now, idleBefore })
  const total = { cleared: page.cleared, freedBytes: page.freedBytes, pages: 1 }
  while (page.more) {
    page = clearJournalRetentionFieldsPage(db, { now, idleBefore })
    total.cleared += page.cleared
    total.freedBytes += page.freedBytes
    total.pages++
  }
  return total
}

describe('clearJournalRetentionFieldsPage', () => {
  it('clears heavy columns on idle chats, keeps stored outputs, outlines readers need, and every payload', () => {
    const db = openMemoryDb()
    seedRows(db)

    const total = runFullPass(db, NOW, IDLE_BEFORE)
    expect(total.cleared).toBe(4)
    expect(total.freedBytes).toBeGreaterThan(0)

    expect(columns(db, 'idle-tool')).toEqual({
      payload: 1,
      output: 0,
      wire_blob: 0,
      outline: 0,
      placement: 1
    })
    // Stored-output row: the blob is the only copy of the text — it stays.
    expect(columns(db, 'idle-stored')).toEqual({
      payload: 1,
      output: 1,
      wire_blob: 0,
      outline: 0,
      placement: 0
    })
    // Root message/turn rows keep outline sources the outline reader selects.
    expect(columns(db, 'idle-message')).toMatchObject({
      payload: 1,
      output: 0,
      outline: 1,
      placement: 1
    })
    expect(columns(db, 'idle-turn')).toMatchObject({ output: 0, outline: 1, placement: 1 })
    expect(columns(db, 'idle-oversized')).toMatchObject({ output: 1 })
    expect(columns(db, 'busy-tool')).toEqual({
      payload: 1,
      output: 1,
      wire_blob: 1,
      outline: 1,
      placement: 1
    })
    expect(
      db
        .prepare(`SELECT json_extract(payload_json,'$.itemId') AS id FROM journal_items WHERE item_id=?`)
        .get('idle-tool')!.id
    ).toBe('idle-tool')

    // Completion marks the pass and restarts the cursor for tomorrow.
    expect(metaValue(db, JOURNAL_RETENTION_CLEAR_COMPLETED_AT)).toBe(NOW)
    expect(metaValue(db, JOURNAL_RETENTION_CLEAR_CURSOR)).toBe(0)

    // Within the daily interval the pass is a no-op.
    const throttled = clearJournalRetentionFieldsPage(db, {
      now: NOW + 60_000,
      idleBefore: IDLE_BEFORE
    })
    expect(throttled).toEqual({ kind: 'retention-clear', more: false, cleared: 0, freedBytes: 0 })

    // A day later a fresh pass runs again and a busy-then-idle chat becomes clearable.
    db.prepare(`UPDATE journal_chat_state SET last_activity_at=? WHERE session_id=?`).run(
      NOW - 40 * DAY_MS,
      BUSY_SESSION.sessionId
    )
    const dayLater = NOW + JOURNAL_RETENTION_CLEAR_INTERVAL_MS
    const refreshed = clearJournalRetentionFieldsPage(db, {
      now: dayLater,
      idleBefore: dayLater - 30 * DAY_MS
    })
    expect(refreshed.cleared).toBe(1)
    expect(columns(db, 'busy-tool')).toMatchObject({ output: 0, wire_blob: 0, outline: 0 })

    expect(String(db.pragma('quick_check', { simple: true }))).toBe('ok')
  })

  it('resumes a pass from its persisted cursor and retries budget-deferred rows, never losing them until tomorrow', () => {
    const db = openMemoryDb()
    seedRows(db)
    // Enough eligible rows to exhaust the row/byte budget mid-table.
    runJournalTransaction(db, () => {
      for (let index = 0; index < 150; index++) {
        insertRow(db, {
          itemId: `bulk-${index}`,
          sessionId: IDLE_SESSION.sessionId,
          outputBytes: 1024,
          wireBlobBytes: 512,
          outlineBytes: 128,
          placementBytes: 64
        })
      }
    })

    const first = clearJournalRetentionFieldsPage(db, { now: NOW, idleBefore: IDLE_BEFORE })
    expect(first.more).toBe(true)
    // The row/time budget stops the first page partway through the table.
    expect(first.cleared).toBeGreaterThanOrEqual(1)
    expect(first.cleared).toBeLessThanOrEqual(64)
    expect(metaValue(db, JOURNAL_RETENTION_CLEAR_CURSOR)).toBeGreaterThan(0)
    expect(metaValue(db, JOURNAL_RETENTION_CLEAR_COMPLETED_AT)).toBeNull()

    // A row the budget deferred must be retried by the next page, never left for tomorrow.
    let pages = 1
    let page = first
    while (page.more) {
      page = clearJournalRetentionFieldsPage(db, { now: NOW, idleBefore: IDLE_BEFORE })
      pages++
    }
    expect(pages).toBeGreaterThanOrEqual(2)

    // Every eligible bulk row is cleared by the end of the same pass.
    const remaining = db
      .prepare(
        `SELECT COUNT(*) AS n FROM journal_items
          WHERE item_id LIKE 'bulk-%' AND (output_blob IS NOT NULL OR wire_blob IS NOT NULL OR outline_source_json IS NOT NULL)`
      )
      .get()!
    expect(remaining.n).toBe(0)
    expect(columns(db, 'bulk-0')).toMatchObject({ output: 0, wire_blob: 0, placement: 1 })
    expect(columns(db, 'busy-tool')).toMatchObject({ output: 1, placement: 1 })
    expect(metaValue(db, JOURNAL_RETENTION_CLEAR_COMPLETED_AT)).toBe(NOW)
    expect(metaValue(db, JOURNAL_RETENTION_CLEAR_CURSOR)).toBe(0)
  })
})
