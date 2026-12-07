import { mkdtempSync, rmSync, statSync } from 'node:fs'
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

function openPinnedJournal(pinnedFrames?: number) {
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
    pinnedFrames,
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
  const pad = (bytes: number) =>
    batch.run([bytes], (size) =>
      writer.prepare('INSERT INTO writes(body) VALUES(zeroblob(?))').run(size)
    )
  const save = () =>
    batch.run(['saved'], (body) => writer.prepare('INSERT INTO writes(body) VALUES(?)').run(body))
  return { owner, writer, reader, filename, pad, save }
}

it('saves with a pinned reader and shrinks the WAL when it leaves without another write', async () => {
  const { owner, writer, reader, filename, pad, save } = openPinnedJournal()
  await pad(18 * 1024 * 1024)
  expect(owner.log).toBeGreaterThanOrEqual(JOURNAL_WAL_BACKPRESSURE_FRAMES)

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
    () => {
      expect(statSync(`${filename}-wal`).size).toBeLessThan(
        32 + JOURNAL_WAL_BACKPRESSURE_FRAMES * (512 + 24)
      )
    },
    { timeout: 2_000 }
  )
})

it('parks bulk saves when a pinned reader consumes the extra WAL room', async () => {
  const { owner, writer, reader, pad, save } = openPinnedJournal(4096)
  await pad(17 * 1024 * 1024)
  expect(owner.log).toBeGreaterThanOrEqual(32_768)
  expect(owner.log).toBeLessThan(36_864)

  await pad(2 * 1024 * 1024)
  expect(owner.pinned).toBe(true)
  expect(owner.log).toBeGreaterThanOrEqual(36_864)
  expect(owner.admits(false)).toBe(false)
  expect(owner.admits(true)).toBe(true)

  const bulk = save()
  try {
    await Promise.resolve()
    expect(writer.prepare('SELECT body FROM writes WHERE id = 3').get()).toBeUndefined()
  } finally {
    reader.exec('COMMIT')
    await bulk
  }
  expect(writer.prepare('SELECT body FROM writes WHERE id = 3').get()).toEqual({ body: 'saved' })
})
