import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JournalSqlBatch } from '../journal-sql-batch'
import { JournalCheckpointOwner } from './journal-checkpoint-owner'
import { journalCheckpointWorkerSource } from './journal-checkpoint-worker-source'
import { JOURNAL_WAL_BACKPRESSURE_FRAMES } from './journal-wal-admission'
import { journalWalWriterRelief } from './journal-wal-writer-relief'

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) {
    await step()
  }
})

it('saves past the WAL ceiling with a pinned reader and restores the bound when it leaves', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-pinned-reader-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const filename = join(root, 'chat.db')
  const writer = new Database(filename)
  cleanup.push(() => writer.close())
  writer.exec(`PRAGMA page_size=512; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
    CREATE TABLE writes(id INTEGER PRIMARY KEY, body BLOB);
    INSERT INTO writes VALUES(0, 'seed');`)
  const owner = new JournalCheckpointOwner(writer, filename, {
    pinnedMs: 300,
    relief: journalWalWriterRelief(writer, filename),
    factory: () =>
      new Worker(journalCheckpointWorkerSource, {
        eval: true,
        workerData: { filename, frames: 1000, retryMs: 10, pinnedRetryMs: 50, sizeLimit: 1e12 }
      })
  })
  cleanup.push(() => owner.close())
  const batch = new JournalSqlBatch(writer, owner)

  const reader = new Database(filename, { readonly: true })
  cleanup.push(() => reader.close())
  reader.exec('BEGIN; SELECT COUNT(*) FROM writes;')
  await batch.run([1], (id) =>
    writer.prepare('INSERT INTO writes VALUES(?, zeroblob(18874368))').run(id)
  )
  expect(owner.log).toBeGreaterThanOrEqual(JOURNAL_WAL_BACKPRESSURE_FRAMES)

  const save = () =>
    batch.run(['saved'], (body) => writer.prepare('INSERT INTO writes(body) VALUES(?)').run(body))
  const bulk = save()
  try {
    await vi.waitFor(
      () => {
        expect(writer.prepare('SELECT body FROM writes WHERE id = 2').get()).toEqual({
          body: 'saved'
        })
      },
      { timeout: 2_000 }
    )
  } finally {
    reader.exec('COMMIT')
    await bulk
  }

  await vi.waitFor(
    async () => {
      await save()
      expect(owner.log).toBeLessThan(JOURNAL_WAL_BACKPRESSURE_FRAMES)
    },
    { timeout: 2_000 }
  )
})
