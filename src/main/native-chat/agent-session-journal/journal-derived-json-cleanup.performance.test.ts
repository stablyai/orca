import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { runJournalTransaction } from './database/journal-database'
import {
  cleanupJournalDerivedJsonPage,
  JOURNAL_DERIVED_JSON_CLEANUP_CURSOR
} from './journal-derived-json-cleanup'

// One cleanup page must do constant bounded work regardless of total table size (N vs 10N)
// and perform zero writes once the persisted cursor reaches the end of the table.

const directories: string[] = []
afterEach(() => {
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function buildLegacyTable(rowCount: number) {
  const dir = mkdtempSync(join(tmpdir(), 'derived-json-cleanup-perf-'))
  directories.push(dir)
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  db.pragma('wal_autocheckpoint = 0')
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`
  ).run(rowCount)
  const insert = db.prepare(
    `INSERT INTO journal_items(
      session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
      hidden,root,kind,message_role,wire_version,wire_bytes,wire_json,outline_source_json,
      payload_json,placement_json
    ) VALUES('chat','epoch',?,?,2,?,0,1,0,?,?,?,1,?,?,?,'{"itemId":"x"}','{"itemId":"x"}')`
  )
  const fakeOutline = JSON.stringify({ item: { itemId: 'x', padding: 'o'.repeat(700) } })
  const fakeWire = JSON.stringify({ itemId: 'x', head: 'w'.repeat(17_000) })
  runJournalTransaction(db, () => {
    for (let i = 1; i <= rowCount; i++) {
      const isUser = i % 10 === 0
      const hasWire = !isUser && i % 5 === 0
      insert.run(
        `item-${i}`,
        i,
        i,
        1,
        isUser ? 'message' : 'tool-call',
        isUser ? 'user' : null,
        hasWire ? fakeWire.length : null,
        hasWire ? fakeWire : null,
        fakeOutline
      )
    }
  })
  db.pragma('wal_checkpoint(TRUNCATE)')
  return db
}

function measureSinglePage(rowCount: number) {
  const db = buildLegacyTable(rowCount)
  try {
    const result = runJournalTransaction(db, () => cleanupJournalDerivedJsonPage(db))
    const walFrames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
    const cursor = Number(
      db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)!.value
    )
    const clearedOutline = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM journal_items WHERE kind='tool-call' AND outline_source_json IS NULL`
        )
        .get()!.c
    )
    return { result, walFrames, cursor, clearedOutline }
  } finally {
    db.close()
  }
}

it('bounds single-page cleanup work to a constant across N and 10N rows and does zero work once finished', () => {
  const small = measureSinglePage(600)
  const large = measureSinglePage(6_000)

  expect(small.result.more).toBe(true)
  expect(large.result.more).toBe(true)
  // Both N and 10N stop at the same bounded page limits (<= 64 rows updated, <= 512 scanned).
  expect(small.clearedOutline).toBeGreaterThan(0)
  expect(small.clearedOutline).toBeLessThanOrEqual(64)
  expect(large.clearedOutline).toBeGreaterThan(0)
  expect(large.clearedOutline).toBeLessThanOrEqual(64)
  expect(large.cursor).toBeLessThanOrEqual(512)
  // WAL frames written per page stay O(1) — not scaling with 10x table size.
  expect(large.walFrames).toBeLessThanOrEqual(Math.ceil(small.walFrames * 1.5) + 4)

  // Once the cursor reaches the end of a 600-row table, a follow-up call writes zero WAL frames.
  const db = buildLegacyTable(600)
  try {
    while (runJournalTransaction(db, () => cleanupJournalDerivedJsonPage(db)).more) {
      // Drain completely.
    }
    db.pragma('wal_checkpoint(TRUNCATE)')
    const idleResult = runJournalTransaction(db, () => cleanupJournalDerivedJsonPage(db))
    const idleFrames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
    expect(idleResult).toEqual({ kind: 'derived-json-cleanup', more: false })
    expect(idleFrames).toBe(0)
  } finally {
    db.close()
  }
})
