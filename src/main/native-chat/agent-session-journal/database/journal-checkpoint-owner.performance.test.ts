// Perf contract (#52026): when a live checkpoint worker took >5s in PASSIVE + F_FULLFSYNC on a multi-GB
// journal DB, JournalCheckpointOwner immediately re-enabled `wal_autocheckpoint = 1000` on the
// hot writer connection, pulling active commits into multi-second inline checkpoints.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JournalCheckpointOwner } from './journal-checkpoint-owner'

const cleanup: (() => unknown)[] = []

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const step of cleanup.splice(0).toReversed()) {
    await step()
  }
})

it('keeps writer wal_autocheckpoint off during a slow off-thread flush and falls back only after the longer silence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-checkpoint-perf-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const filename = join(root, 'chat.db')
  const writer = new Database(filename)
  cleanup.push(() => writer.close())
  writer.exec(`PRAGMA page_size=512; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
    CREATE TABLE writes(id INTEGER PRIMARY KEY, body BLOB);`)

  const lastIds: number[] = []
  const slowWorker = Object.assign(new EventEmitter(), {
    postMessage: (message: { type: string; id?: number }) => {
      if (message.type === 'stop') {
        queueMicrotask(() => slowWorker.emit('exit', 0))
        return
      }
      if (typeof message.id === 'number') {
        lastIds.push(message.id)
      }
    },
    unref: () => {},
    terminate: async () => 0
  })

  const owner = new JournalCheckpointOwner(writer, filename, {
    factory: () => slowWorker,
    stallMs: 5_000,
    writerFallbackStallMs: 30_000
  })
  cleanup.push(() => owner.close())

  // Push past the 32,768-frame bulk WAL ceiling so admission actually blocks before stallMs.
  writer.prepare('INSERT INTO writes VALUES(?, zeroblob(18874368))').run(1)
  owner.afterCommit()
  expect(owner.admits(false)).toBe(false)
  expect(Number(writer.pragma('wal_autocheckpoint', { simple: true }))).toBe(0)

  // Past 5s admission stall, before 30s fallback: admission opens, but writer still avoids inline checkpoints.
  vi.advanceTimersByTime(10_000)
  expect(owner.admits(false)).toBe(true)
  writer.prepare("INSERT INTO writes VALUES(?, 'mid-flush')").run(2)
  owner.afterCommit()
  expect(Number(writer.pragma('wal_autocheckpoint', { simple: true }))).toBe(0)

  // Past 30s unanswered silence: writer enables inline fallback so WAL growth stays bounded.
  vi.advanceTimersByTime(25_000)
  writer.prepare("INSERT INTO writes VALUES(?, 'fallback')").run(3)
  owner.afterCommit()
  expect(Number(writer.pragma('wal_autocheckpoint', { simple: true }))).toBe(1000)

  // Once the worker answers, writer returns to off-thread checkpointing.
  slowWorker.emit('message', { type: 'checked', id: lastIds.at(-1) ?? 0, ran: true })
  expect(Number(writer.pragma('wal_autocheckpoint', { simple: true }))).toBe(0)
})
