import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import { JournalSqlBatch } from '../sql-writer/journal-sql-batch'
import { journalSqlReaderPath } from '../sql-writer/journal-sql-worker-bundle.test-fixture'
import { JOURNAL_SIZE_LIMIT_BYTES } from './journal-database'
import { JournalCheckpointOwner } from './journal-checkpoint-owner'
import { journalCheckpointWorkerSource } from './journal-checkpoint-worker-source'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import { journalWalWriterRelief } from './journal-wal-writer-relief'

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const step of cleanup.splice(0).toReversed()) {
    await step()
  }
})

function openPinnedJournal() {
  const root = mkdtempSync(join(tmpdir(), 'journal-pinned-reader-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const filename = join(root, 'chat.db')
  const writer = new Database(filename)
  cleanup.push(() => writer.close())
  // 2 KiB pages: 70,000 frames is ~145 MiB, exceeding both the 65,536-frame ceiling and 128 MiB limit.
  writer.exec(`PRAGMA page_size=2048; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
    PRAGMA journal_size_limit=${JOURNAL_SIZE_LIMIT_BYTES};
    CREATE TABLE writes(id INTEGER PRIMARY KEY, body BLOB);
    INSERT INTO writes VALUES(0, 'seed');`)
  const owner = new JournalCheckpointOwner(writer, filename, {
    relief: journalWalWriterRelief(writer, filename),
    factory: () =>
      new Worker(journalCheckpointWorkerSource, {
        eval: true,
        workerData: {
          filename,
          frames: 1000,
          retryMs: 10,
          pinnedRetryMs: 50,
          sizeLimit: JOURNAL_SIZE_LIMIT_BYTES
        }
      })
  })
  cleanup.push(() => owner.close())
  const batch = new JournalSqlBatch(writer, owner)
  return { owner, writer, batch, filename }
}

it('commits past 70,000 WAL frames under a pinned reader and truncates under 128 MiB after COMMIT', async () => {
  const { owner, writer, batch, filename } = openPinnedJournal()
  const reader = new Database(filename, { readonly: true })
  cleanup.push(() => reader.close())
  reader.exec('BEGIN; SELECT COUNT(*) FROM writes;')
  let readerOpen = true
  const closeReader = () => {
    if (readerOpen) {
      readerOpen = false
      reader.exec('COMMIT')
    }
  }
  cleanup.push(closeReader)

  // Push past 70,000 frames (~145 MiB) while the reader pins the WAL; every commit must land under 1 s.
  for (let i = 0; i < 4; i += 1) {
    const startedAt = performance.now()
    await batch.run([38 * 1024 * 1024], (size) =>
      writer.prepare('INSERT INTO writes(body) VALUES(zeroblob(?))').run(size)
    )
    expect(performance.now() - startedAt).toBeLessThan(1_000)
  }
  expect(owner.log).toBeGreaterThan(70_000)
  expect(statSync(`${filename}-wal`).size).toBeGreaterThan(JOURNAL_SIZE_LIMIT_BYTES)

  const saveStartedAt = performance.now()
  await batch.run(['saved'], (body) =>
    writer.prepare('INSERT INTO writes(body) VALUES(?)').run(body)
  )
  expect(performance.now() - saveStartedAt).toBeLessThan(1_000)
  expect(writer.prepare("SELECT body FROM writes WHERE body = 'saved'").get()).toEqual({
    body: 'saved'
  })

  // Release the reader with no further writes: worker retry -> onChecked -> truncate shrinks the WAL.
  closeReader()
  await vi.waitFor(
    () => {
      expect(statSync(`${filename}-wal`).size).toBeLessThan(JOURNAL_SIZE_LIMIT_BYTES)
    },
    { timeout: 3_000 }
  )
})

// Bun's exit checkpoint empties this WAL, except on macOS, where SQLite refuses it on a readonly connection.
it('retires an idle reader without checkpointing the WAL under the writer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-idle-reader-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const filename = await initializeJournalDomainDatabase(root)
  const { db } = openJournalDomainDatabase(filename)
  cleanup.push(() => db.close())
  const readers = new JournalSqlReaderPool(filename, join(root, 'none.db'), journalSqlReaderPath())
  cleanup.push(() => readers.close())
  await readers.importState('chat')
  db.exec('CREATE TABLE writes(body); INSERT INTO writes VALUES(zeroblob(200000))')
  db.pragma('wal_checkpoint(PASSIVE)')
  const size = statSync(`${filename}-wal`).size
  expect(size).toBeGreaterThan(200_000)

  await readers.close()

  expect(statSync(`${filename}-wal`).size).toBe(size)
})

it('retires a busy reader without checkpointing the WAL under the writer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-busy-reader-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const filename = await initializeJournalDomainDatabase(root)
  const { db } = openJournalDomainDatabase(filename)
  cleanup.push(() => db.close())
  const readers = new JournalSqlReaderPool(filename, join(root, 'none.db'), journalSqlReaderPath())
  cleanup.push(() => readers.close())
  await readers.importState('chat')
  db.exec('CREATE TABLE writes(body); INSERT INTO writes VALUES(zeroblob(200000))')
  db.pragma('wal_checkpoint(PASSIVE)')
  const size = statSync(`${filename}-wal`).size
  expect(size).toBeGreaterThan(200_000)

  const terminate = vi.spyOn(Worker.prototype, 'terminate')
  const first = readers.importState('chat').then(
    () => null,
    (error: unknown) => error
  )
  const second = readers.importState('chat').then(
    () => null,
    (error: unknown) => error
  )
  await readers.close()

  for (const error of [await first, await second]) {
    expect(error).toBeInstanceOf(AgentSessionJournalError)
    expect(error instanceof AgentSessionJournalError ? error.code : null).toBe('journal_closed')
  }
  expect(terminate).not.toHaveBeenCalled()
  expect(statSync(`${filename}-wal`).size).toBe(size)
})
