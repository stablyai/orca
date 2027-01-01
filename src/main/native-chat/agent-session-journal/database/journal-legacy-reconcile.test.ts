import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type Database from '../../../sqlite/sync-database'
import { openJournalDatabase, runJournalTransaction } from './journal-database'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import { journalDatabasePath, journalDomainDatabasePath } from './journal-host-database'
import { insertJournalRow, publishJournalSessionEpoch } from '../durable-rows/journal-row-table'
import { journalSqlRetryRows } from '../legacy-retirement/journal-sql-retry-rows.test-fixture'
import { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { JournalSqlConversions } from '../conversion/journal-sql-conversions'
import { JournalConversionStorageError } from '../conversion/journal-conversion-storage-error'
import { journalSqlReaderPath } from '../sql-writer/journal-sql-worker-bundle.test-fixture'
import { applyJournalSqlMaintenance, type JournalSqlMaintenance } from '../journal-sql-maintenance'
import { JournalSqlActivity } from '../maintenance/journal-sql-activity'
import { JournalSqlBackgroundMaintenance } from '../maintenance/journal-sql-background-maintenance'
import type { JournalRow } from '../durable-rows/journal-row-schema'

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) {
    await close()
  }
})

const rows = journalSqlRetryRows(false)

type ItemRow = Extract<JournalRow, { kind: 'item' }>
const savedTurn = rows.find(
  (row): row is ItemRow => row.kind === 'item' && row.itemId === 'failed'
)!
const tip = Math.max(...rows.map((row) => row.seq))

function turn(itemId: string, seq: number): ItemRow {
  return {
    ...savedTurn,
    seq,
    itemId,
    body: { kind: 'turn', turnId: itemId, state: 'completed', outcome: 'success' }
  }
}

/** An older Orca's writable open, adding a chat with its record, tab and saved history. */
function olderOrcaChat(original: Database.Database, sessionId: string, history: JournalRow[]) {
  runJournalTransaction(original, () => {
    publishJournalSessionEpoch(original, { sessionId, workspaceId: 'workspace' }, 'epoch')
    history.forEach((row) => insertJournalRow(original, sessionId, row))
    original
      .prepare('INSERT INTO agent_session_records VALUES(?,?)')
      .run(sessionId, JSON.stringify({ sessionId, lease: { sessionId } }))
    original
      .prepare('INSERT INTO agent_session_tabs VALUES(?,?,?)')
      .run(`tab-${sessionId}`, sessionId, 0)
  })
}

async function upgrade(root: string) {
  const filename = await initializeJournalDomainDatabase(root)
  const { db } = openJournalDomainDatabase(filename)
  const pool = new JournalSqlReaderPool(filename, journalDatabasePath(root), journalSqlReaderPath())
  const writer = {
    maintain: async (operation: JournalSqlMaintenance) =>
      runJournalTransaction(db, () => applyJournalSqlMaintenance(db, operation))
  }
  const conversions = new JournalSqlConversions(writer, pool, async () => {})
  return {
    db,
    writer,
    pool,
    conversions,
    convert: (sessionId: string) => conversions.ensure(sessionId),
    /** One background pass over converted chats awaiting a compare, as maintenance runs it. */
    compare: async () => {
      const page = await pool.database({ kind: 'legacy-compares', after: null })
      for (const compare of page.kind === 'legacy-compares' ? page.compares : []) {
        const result = await pool.compareLegacyChat(compare.sessionId)
        runJournalTransaction(db, () =>
          applyJournalSqlMaintenance(db, { kind: 'legacy-compare-settle', ...compare, ...result! })
        )
      }
    },
    close: async () => {
      await conversions.close()
      await pool.close()
      db.close()
    }
  }
}

function items(db: Database.Database, sessionId: string): string[] {
  return db
    .prepare('SELECT item_id FROM journal_items WHERE session_id=? ORDER BY ordinal')
    .all(sessionId)
    .map((row) => String(row.item_id))
}

it('folds a Kimi step converted after idle compaction finished', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-late-kimi-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const { db: original } = openJournalDatabase(journalDatabasePath(root))
  cleanup.push(() => original.close())
  const key = (recordId: string) =>
    agentJournalItemKey({ provider: 'legacy', agent: 'kimi', sessionId: 'chat', recordId })
  const turnId = 'p:k:prompt'
  const turnItemId = key(`turn-lifecycle:${turnId}`)
  olderOrcaChat(original, 'chat', [
    {
      ...rows[0],
      kind: 'epoch',
      reason: 'session_created',
      providerHandle: { kind: 'opaque', agent: 'kimi', value: 'k' }
    },
    {
      ...savedTurn,
      seq: 2,
      itemId: turnItemId,
      body: { kind: 'turn', turnId, state: 'completed', completedAt: 200 }
    },
    ...['one ', 'two'].map((text, i): ItemRow => ({
      ...savedTurn,
      seq: 3 + i,
      itemId: key(`item:p:k:k/${encodeURIComponent(`message:["thought_1_1_${i}","reasoning"]`)}`),
      turnScope: { kind: 'turn', turnItemId },
      body: { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text }] }
    }))
  ])
  const store = await upgrade(root)
  cleanup.push(store.close)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  cleanup.push(() => {
    vi.useRealTimers()
  })
  vi.spyOn(store.pool, 'conversionStorage').mockResolvedValueOnce({
    freeBytes: 0,
    totalBytes: 100 * 1024 ** 3
  })
  const errors: unknown[] = []
  const maintenance = new JournalSqlBackgroundMaintenance(
    store.writer,
    store.pool,
    store.conversions,
    new JournalSqlActivity(),
    (error) => errors.push(error)
  )
  cleanup.push(() => maintenance.stop())
  await maintenance.start()
  expect(store.conversions.deferred()).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  await maintenance.settled()
  await store.convert('chat')
  await vi.advanceTimersByTimeAsync(60_000)
  await maintenance.settled()
  expect(errors).toEqual([expect.any(JournalConversionStorageError)])
  expect(
    store.db
      .prepare(`SELECT json_extract(payload_json,'$.body.blocks[0].text') AS text
    FROM journal_items WHERE message_role='reasoning' ORDER BY ordinal`)
      .all()
  ).toEqual([{ text: 'one two' }])
})

it('keeps every chat and turn an older Orca saved after a downgrade, without changing either side', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-reconcile-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const { db: original } = openJournalDatabase(journalDatabasePath(root))
  cleanup.push(() => original.close())
  olderOrcaChat(original, 'converted', rows)
  olderOrcaChat(original, 'unopened', rows)
  olderOrcaChat(original, 'closed', rows)
  original
    .prepare('INSERT INTO agent_session_records VALUES(?,?)')
    .run('empty', JSON.stringify({ sessionId: 'empty', lease: { sessionId: 'empty' } }))

  // Upgrade: one chat converts, then the user goes back to the older Orca.
  const first = await upgrade(root)
  expect(await first.convert('converted')).toBe('epoch')
  const converted = items(first.db, 'converted')
  // Deleted here before the downgrade, then continued in the older Orca.
  first.db.prepare("DELETE FROM agent_session_records WHERE session_id='unopened'").run()
  first.db.prepare("DELETE FROM agent_session_tabs WHERE session_id='unopened'").run()
  first.db.prepare("DELETE FROM agent_session_records WHERE session_id='empty'").run()
  // Closed here (record kept), then continued in the older Orca.
  first.db.prepare("DELETE FROM agent_session_tabs WHERE session_id='closed'").run()
  await first.close()

  runJournalTransaction(original, () => {
    insertJournalRow(original, 'converted', turn('older-turn', tip + 1))
    insertJournalRow(original, 'unopened', turn('older-unopened-turn', tip + 1))
    insertJournalRow(original, 'closed', turn('older-closed-turn', tip + 1))
    original
      .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
      .run('older-upload', 'converted', 100)
  })
  olderOrcaChat(original, 'started-older', [rows[0], turn('started-turn', 2)])
  original.pragma('wal_checkpoint(TRUNCATE)')
  const originalBytes = createHash('sha256')
    .update(readFileSync(journalDatabasePath(root)))
    .digest('hex')

  const second = await upgrade(root)
  cleanup.push(second.close)
  const { db } = second
  expect(items(db, 'converted')).toEqual(converted)
  const [copy] = db
    .prepare(`SELECT session_id FROM agent_session_records
      WHERE session_id NOT IN ('converted','unopened','started-older','closed')`)
    .all()
    .map((row) => String(row.session_id))
  // Terminal restore waits for the open, so the copy's history converts later, from the original.
  expect(items(db, copy)).toEqual([])
  expect(await second.convert(copy)).toBe('epoch')
  expect(items(db, copy)).toEqual([...converted, 'older-turn'])
  expect(
    JSON.parse(
      String(
        db.prepare('SELECT record_json FROM agent_session_records WHERE session_id=?').get(copy)!
          .record_json
      )
    )
  ).toEqual({ sessionId: copy, lease: { sessionId: copy } })
  expect(
    db
      .prepare('SELECT session_id FROM agent_session_tabs')
      .all()
      .map((row) => String(row.session_id))
      .toSorted()
  ).toEqual([copy, 'closed', 'converted', 'started-older', 'unopened'].toSorted())
  expect(await second.convert('started-older')).toBe('epoch')
  expect(items(db, 'started-older')).toEqual(['started-turn'])
  expect(await second.convert('unopened')).toBe('epoch')
  expect(items(db, 'unopened')).toContain('older-unopened-turn')
  expect(
    db
      .prepare('SELECT session_id FROM agent_session_attachment_claims WHERE upload_id=?')
      .all('older-upload')
      .map((row) => String(row.session_id))
      .toSorted()
  ).toEqual([copy, 'converted'].toSorted())
  expect(
    createHash('sha256')
      .update(readFileSync(journalDatabasePath(root)))
      .digest('hex')
  ).toBe(originalBytes)

  expect(
    db.prepare("SELECT 1 FROM agent_session_records WHERE session_id='empty'").get()
  ).toBeUndefined()
  // A later launch with nothing new written keeps exactly one copy.
  await second.close()
  cleanup.pop()
  const third = await upgrade(root)
  cleanup.push(third.close)
  expect(third.db.prepare('SELECT COUNT(*) AS records FROM agent_session_records').get()).toEqual({
    records: 5
  })
})

it('fills in revisions for chats converted before they were kept, then still keeps later turns', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-reconcile-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const { db: original } = openJournalDatabase(journalDatabasePath(root))
  cleanup.push(() => original.close())
  olderOrcaChat(original, 'converted', rows)
  original.pragma('wal_checkpoint(TRUNCATE)')
  const first = await upgrade(root)
  expect(await first.convert('converted')).toBe('epoch')
  // As a build from before revisions were kept left it.
  first.db.exec(`DELETE FROM agent_session_store_meta WHERE key LIKE 'journal.legacy-revision%'`)
  await first.close()

  const unchanged = await upgrade(root)
  expect(unchanged.db.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([
    { session_id: 'converted' }
  ])
  await unchanged.close()

  runJournalTransaction(original, () => {
    insertJournalRow(original, 'converted', turn('older-turn', tip + 1))
  })
  original.pragma('wal_checkpoint(TRUNCATE)')
  await (await upgrade(root)).close()

  // Written twice more before the copy converted: that copy reads the current original, so no second.
  for (const [index, itemId] of ['older-turn-2', 'older-turn-3'].entries()) {
    runJournalTransaction(original, () => {
      insertJournalRow(original, 'converted', turn(itemId, tip + 2 + index))
    })
    original.pragma('wal_checkpoint(TRUNCATE)')
    if (index === 0) {
      await (await upgrade(root)).close()
    }
  }
  const later = await upgrade(root)
  cleanup.push(later.close)
  const copies = later.db
    .prepare("SELECT session_id FROM agent_session_records WHERE session_id!='converted'")
    .all()
    .map((row) => String(row.session_id))
  expect(copies).toHaveLength(1)
  expect(await later.convert(copies[0]!)).toBe('epoch')
  expect(items(later.db, copies[0]!)).toEqual(
    expect.arrayContaining(['older-turn', 'older-turn-2', 'older-turn-3'])
  )
  expect(
    later.db
      .prepare("SELECT value FROM agent_session_store_meta WHERE key='session_tabs_recorded'")
      .get()
  ).toEqual({ value: '1' })
})

it('records a chat it cannot keep and does not retry it until the older Orca writes it again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-reconcile-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const { db: original } = openJournalDatabase(journalDatabasePath(root))
  cleanup.push(() => original.close())
  olderOrcaChat(original, 'kept', rows)
  await (await upgrade(root)).close()
  olderOrcaChat(original, 'refused', [rows[0], turn('refused-turn', 2)])
  original.pragma('wal_checkpoint(TRUNCATE)')

  const blocked = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
  blocked.exec(`CREATE TRIGGER refused BEFORE INSERT ON agent_session_records
    WHEN NEW.session_id='refused' BEGIN SELECT RAISE(ABORT,'record refused'); END`)
  blocked.close()
  const failing = openJournalDomainDatabase(await initializeJournalDomainDatabase(root)).db
  const recorded = (key: string) =>
    failing.prepare('SELECT value FROM agent_session_store_meta WHERE key=?').get(key)?.value
  expect(JSON.parse(String(recorded('journal.legacy-failed:refused')))).toMatchObject({
    error: expect.stringContaining('record refused')
  })
  expect(recorded('journal.legacy-revisions-kept.v1')).toBe('1')
  failing.exec('DROP TRIGGER refused')
  failing.close()

  const refusedRecord = (db: Database.Database) =>
    db.prepare("SELECT 1 FROM agent_session_records WHERE session_id='refused'").get()
  const absorbed = await upgrade(root)
  expect(refusedRecord(absorbed.db)).toBeUndefined()
  await absorbed.close()

  insertJournalRow(original, 'refused', turn('refused-turn-2', 3))
  original.pragma('wal_checkpoint(TRUNCATE)')
  const retried = await upgrade(root)
  cleanup.push(retried.close)
  expect(refusedRecord(retried.db)).toEqual({ 1: 1 })
})

it.each(['ABORT', 'ROLLBACK'] as const)(
  'isolates a %s claim refusal and retains recovery across launches',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-legacy-reconcile-'))
    cleanup.push(() => rmSync(root, { recursive: true, force: true }))
    const { db: original } = openJournalDatabase(journalDatabasePath(root))
    cleanup.push(() => original.close())
    olderOrcaChat(original, 'existing', rows)
    await (await upgrade(root)).close()
    for (const id of ['before', 'rejected', 'after']) {
      olderOrcaChat(original, id, [rows[0], turn(`${id}-turn`, 2)])
      original
        .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
        .run(`upload-${id}`, id, 100)
    }
    original
      .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
      .run('upload-retained', 'rejected', 100)
    mkdirSync(join(agentSessionAttachmentStoreRoot(root), 'upload-retained'), { recursive: true })
    original.pragma('wal_checkpoint(TRUNCATE)')
    const blocked = openJournalDomainDatabase(journalDomainDatabasePath(root)).db
    blocked.exec(`CREATE TRIGGER refuse_claim BEFORE INSERT ON agent_session_attachment_claims
    WHEN NEW.upload_id='upload-rejected' BEGIN SELECT RAISE(${mode},'upload unavailable'); END`)
    blocked.close()

    const kept = await upgrade(root)
    expect(await kept.convert('after')).toBe('epoch')
    expect(items(kept.db, 'after')).toEqual(['after-turn'])
    expect(
      kept.db
        .prepare(
          'SELECT upload_id,session_id FROM agent_session_attachment_claims ORDER BY upload_id'
        )
        .all()
    ).toEqual([
      { upload_id: 'upload-after', session_id: 'after' },
      { upload_id: 'upload-before', session_id: 'before' },
      { upload_id: 'upload-retained', session_id: 'rejected' }
    ])
    expect(
      JSON.parse(
        String(
          kept.db
            .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
            .get('journal.legacy-failed:rejected')?.value
        )
      )
    ).toMatchObject({ error: 'upload unavailable' })
    kept.db.exec('DROP TRIGGER refuse_claim')
    await kept.close()
    olderOrcaChat(original, 'later', [rows[0], turn('later-turn', 2)])
    original.pragma('wal_checkpoint(TRUNCATE)')

    const again = await upgrade(root)
    cleanup.push(again.close)
    expect(
      again.db.prepare('SELECT 1 FROM agent_session_records WHERE session_id=?').get('rejected')
    ).toBeUndefined()
    expect(
      again.db.prepare('SELECT session_id FROM agent_session_records ORDER BY session_id').all()
    ).toEqual([
      { session_id: 'after' },
      { session_id: 'before' },
      { session_id: 'existing' },
      { session_id: 'later' }
    ])
    again.db.exec(`CREATE TRIGGER refuse_claim BEFORE INSERT ON agent_session_attachment_claims
    WHEN NEW.upload_id='upload-rejected' BEGIN SELECT RAISE(${mode},'upload unavailable'); END`)
    await again.close()
    cleanup.pop()
    original
      .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
      .run('upload-added-later', 'rejected', 200)
    mkdirSync(join(agentSessionAttachmentStoreRoot(root), 'upload-added-later'), {
      recursive: true
    })
    original.pragma('wal_checkpoint(TRUNCATE)')
    const added = await upgrade(root)
    expect(
      added.db
        .prepare(
          'SELECT upload_id FROM agent_session_attachment_claims WHERE session_id=? ORDER BY upload_id'
        )
        .all('rejected')
    ).toEqual([{ upload_id: 'upload-added-later' }, { upload_id: 'upload-retained' }])
    expect(
      added.db.prepare('SELECT 1 FROM agent_session_records WHERE session_id=?').get('rejected')
    ).toBeUndefined()
    await added.close()
    original
      .prepare('DELETE FROM agent_session_attachment_claims WHERE upload_id=?')
      .run('upload-rejected')
    original.pragma('wal_checkpoint(TRUNCATE)')
    const recovered = await upgrade(root)
    cleanup.push(recovered.close)
    expect(
      recovered.db.prepare('SELECT 1 FROM agent_session_records WHERE session_id=?').get('rejected')
    ).toBeDefined()
    expect(
      recovered.db
        .prepare('SELECT 1 FROM agent_session_store_meta WHERE key=?')
        .get('journal.legacy-failed:rejected')
    ).toBeUndefined()
  }
)

it('keeps attachment-only claims even when the original history is unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-reconcile-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const { db: original } = openJournalDatabase(journalDatabasePath(root))
  cleanup.push(() => original.close())
  olderOrcaChat(original, 'existing', rows)
  await (await upgrade(root)).close()
  original
    .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
    .run('attached-without-history', 'existing', 100)
  original.pragma('wal_checkpoint(TRUNCATE)')

  for (let launch = 0; launch < 2; launch++) {
    const opened = await upgrade(root)
    try {
      expect(
        opened.db.prepare('SELECT upload_id,session_id FROM agent_session_attachment_claims').all()
      ).toEqual([{ upload_id: 'attached-without-history', session_id: 'existing' }])
    } finally {
      await opened.close()
    }
  }
})

it('keeps the original upload custody when a forced copy cannot be adopted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-reconcile-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const { db: original } = openJournalDatabase(journalDatabasePath(root))
  cleanup.push(() => original.close())
  olderOrcaChat(original, 'converted', rows)
  const first = await upgrade(root)
  expect(await first.convert('converted')).toBe('epoch')
  first.db
    .prepare('INSERT INTO agent_session_store_meta VALUES(?,?)')
    .run('journal.legacy-copy-due:converted', '1')
  await first.close()
  original
    .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
    .run('original-upload', 'converted', 100)
  original
    .prepare('UPDATE agent_session_records SET record_json=? WHERE session_id=?')
    .run('{', 'converted')
  original.pragma('wal_checkpoint(TRUNCATE)')

  const kept = await upgrade(root)
  cleanup.push(kept.close)
  expect(
    kept.db.prepare('SELECT upload_id,session_id FROM agent_session_attachment_claims').all()
  ).toEqual([{ upload_id: 'original-upload', session_id: 'converted' }])
  expect(kept.db.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([
    { session_id: 'converted' }
  ])
  expect(
    kept.db
      .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
      .get('journal.legacy-failed:converted')
  ).toBeDefined()
  await kept.close()
  cleanup.pop()
  original
    .prepare('INSERT INTO agent_session_attachment_claims VALUES(?,?,?)')
    .run('later-original-upload', 'converted', 200)
  original.pragma('wal_checkpoint(TRUNCATE)')
  const later = await upgrade(root)
  cleanup.push(later.close)
  expect(
    later.db
      .prepare('SELECT upload_id FROM agent_session_attachment_claims ORDER BY upload_id')
      .all()
  ).toEqual([{ upload_id: 'later-original-upload' }, { upload_id: 'original-upload' }])
  expect(later.db.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([
    { session_id: 'converted' }
  ])
})
