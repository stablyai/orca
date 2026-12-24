import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sync-database'
import type { WorkerRequestTransport } from '../../worker-threads/worker-thread-transport'
import { KeyedJsonRowCache, parseKeyedJsonRows } from './keyed-json-row-cache'
import { RowCacheWalCheckpoints, spawnRowCacheCheckpointWorker } from './row-cache-wal-checkpoints'

type Reply = { id: number; ok: boolean; catchUp?: boolean; unsupported?: boolean }

// The service's catch-up delay; fake timers fire it exactly instead of waiting it out.
const CATCH_UP_IDLE_MS = 100

// The worker declines older SQLite (see its source), and then connections checkpoint themselves.
const workerSqliteSupported = (() => {
  const probe = new SyncDatabase(':memory:')
  try {
    const version = String(probe.prepare('SELECT sqlite_version() AS v').get()?.v)
    const [major, minor, patch] = version.split('.').map(Number)
    return major > 3 || (major === 3 && (minor > 51 || (minor === 51 && patch >= 3)))
  } finally {
    probe.close()
  }
})()

const cleanups: (() => Promise<void> | void)[] = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  // Every stage runs even when an earlier one fails, so no worker or file outlives the test.
  const errors: unknown[] = []
  for (const cleanup of cleanups.splice(0).toReversed()) {
    try {
      await cleanup()
    } catch (error) {
      errors.push(error)
    }
  }
  vi.useRealTimers()
  if (errors.length > 0) {
    throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'test cleanup failed')
  }
})

function tempPath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-row-cache-checkpoints-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'cache.db')
}

/** The real checkpoint worker for `path`, with every request and reply it handles recorded. */
function realWorker(path: string) {
  const replies: Reply[] = []
  let posted = 0
  let replied: (() => void) | null = null
  const workers: WorkerRequestTransport[] = []
  const checkpoints = new RowCacheWalCheckpoints(() => {
    const worker = spawnRowCacheCheckpointWorker()
    const post = worker.postMessage.bind(worker)
    worker.postMessage = (message: unknown) => {
      posted++
      post(message)
    }
    // Registered before the service's own listener, so a reply is handled once this resolves.
    worker.on('message', (reply: Reply) => {
      replies.push(reply)
      replied?.()
    })
    workers.push(worker)
    return worker
  })
  cleanups.push(async () => {
    // Resolves on each thread's exit event, after the service's own exit listener ran; the temp
    // directory is removed only after this stage.
    const exits = await Promise.allSettled(workers.map((worker) => worker.terminate()))
    expect(exits.map(({ status }) => status)).toEqual(['fulfilled'])
    // The service saw the exit: it hands checkpoints back and no closing handle pins the file.
    expect(checkpoints.available(path)).toBe(false)
    expect(() => checkpoints.assertRemovable(path)).not.toThrow()
  })
  return {
    checkpoints,
    replies,
    /** The service sent this file's checkpoints to the real worker, which answered every one. */
    expectAdmitted(): void {
      expect(workers).toHaveLength(1)
      expect(replies.length).toBeGreaterThan(0)
      expect(replies.every((reply) => reply.ok && !reply.unsupported)).toBe(true)
      expect(checkpoints.available(path)).toBe(true)
    },
    /** Answers every posted checkpoint and fires each catch-up it schedules, until none is owed. */
    async settle(): Promise<void> {
      for (;;) {
        while (replies.length < posted) {
          await new Promise<void>((resolve) => {
            replied = resolve
          })
          replied = null
        }
        vi.advanceTimersByTime(CATCH_UP_IDLE_MS)
        if (replies.length === posted) {
          return
        }
      }
    }
  }
}

function openCache(path: string, checkpoints: RowCacheWalCheckpoints): KeyedJsonRowCache {
  const cache = new KeyedJsonRowCache(path, {
    schemaVersion: 1,
    busyTimeoutMs: 0,
    walCheckpoints: checkpoints
  })
  cleanups.push(() => cache.close())
  return cache
}

const row = (key: string, value: string) => ({ key, json: JSON.stringify(value) })
const rowsOf = (count: number, step = 1) =>
  Array.from({ length: Math.ceil(count / step) }, (_, i) =>
    row(`k${i * step}`, `${i * step}:${'x'.repeat(1000)}`)
  )

function inspect(path: string): {
  autoVacuum: number
  free: number
  walFrames: number
  walPending: number
} {
  const db = new SyncDatabase(path)
  try {
    const autoVacuum = Number(db.pragma('auto_vacuum', { simple: true }))
    const free = Number(db.pragma('freelist_count', { simple: true }))
    const wal = db.prepare('PRAGMA wal_checkpoint(NOOP)').get()
    const log = Number(wal?.log)
    return { autoVacuum, free, walFrames: log, walPending: log - Number(wal?.checkpointed) }
  } finally {
    db.close()
  }
}

/** The rows a restart would load, after SQLite confirms the file is intact. */
function storedValues(path: string): unknown[] {
  const db = new SyncDatabase(path)
  try {
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
  } finally {
    db.close()
  }
  const loaded = new KeyedJsonRowCache(path, { schemaVersion: 1, holdConnection: false }).load(
    () => null
  )
  if (loaded.kind !== 'rows') {
    throw new Error(`unexpected load: ${loaded.kind}`)
  }
  return parseKeyedJsonRows(loaded.rows).map(({ value }) => value)
}

// Seeding and checkpointing a few megabytes on a loaded CI host can outlast the default timeout.
describe.runIf(workerSqliteSupported)('row-cache checkpoint worker', { timeout: 60_000 }, () => {
  it('leaves free pages alone, so the next patch keeps its keyed fast path', async () => {
    const path = tempPath()
    const worker = realWorker(path)
    const cache = openCache(path, worker.checkpoints)
    cache.write(rowsOf(5000))
    // Deleting nine rows in ten leaves hundreds of free pages behind.
    const kept = rowsOf(5000, 10)
    cache.write(kept)
    await worker.settle()
    const before = inspect(path)

    const full = vi.fn(() => kept)
    cache.patch(new Map([['k0', JSON.stringify('patched')]]), full)
    await worker.settle()

    // A reclaim from the worker's connection would change data_version: a full main-thread rescan.
    expect(full).not.toHaveBeenCalled()
    // Preconditions under which the pre-fix worker would have reclaimed pages.
    expect(before.autoVacuum).toBe(2)
    expect(before.free).toBeGreaterThanOrEqual(64)
    expect(inspect(path).free).toBe(before.free)
    worker.expectAdmitted()
    expect(storedValues(path)).toEqual([
      'patched',
      ...kept.slice(1).map(({ json }) => JSON.parse(json))
    ])
  })

  it('checkpoints beside a writer that holds the lock, then reconciles its commit', async () => {
    const path = tempPath()
    const worker = realWorker(path)
    const cache = openCache(path, worker.checkpoints)
    cache.write(rowsOf(5000))
    const kept = rowsOf(5000, 10)
    cache.write(kept)
    await worker.settle()

    const writer = new SyncDatabase(path)
    cleanups.push(() => writer.close())
    writer.pragma('busy_timeout = 0')
    writer.pragma('wal_autocheckpoint = 0')
    // Enough external frames that the worker's next request runs a real PASSIVE checkpoint.
    for (let pass = 0; pass < 8; pass++) {
      writer.exec('UPDATE rows SET seq = seq + 1')
    }
    writer.exec('BEGIN IMMEDIATE')
    writer.prepare('UPDATE rows SET value = ? WHERE key = ?').run(JSON.stringify('theirs'), 'k10')
    // The lock is held before the worker sees the request, so nothing here depends on timing.
    const probe = worker.checkpoints.attach(path, () => {})
    if (probe === null) {
      throw new Error('the checkpoint worker should accept a registration')
    }
    cleanups.push(() => worker.checkpoints.detach(probe))
    const before = inspect(path)
    expect(before.walPending).toBeGreaterThanOrEqual(1000)
    worker.checkpoints.request(probe)
    await worker.settle()

    // It checkpointed every committed frame and committed nothing itself.
    const after = inspect(path)
    expect(after).toEqual({ ...before, walPending: 0 })
    expect(before.autoVacuum).toBe(2)
    expect(before.free).toBeGreaterThanOrEqual(64)
    worker.expectAdmitted()
    writer.exec('COMMIT')

    // The external commits changed data_version, so the next patch reconciles every row.
    const full = vi.fn(() => [row('k0', 'mine'), ...kept.slice(1)])
    cache.patch(new Map([['k0', JSON.stringify('mine')]]), full)
    expect(full).toHaveBeenCalledOnce()
    expect(storedValues(path)).toEqual([
      'mine',
      ...kept.slice(1).map(({ json }) => JSON.parse(json))
    ])
  })

  it('asks for one catch-up behind a pinned reader, then stops on its final reply', async () => {
    const path = tempPath()
    const worker = realWorker(path)
    const cache = openCache(path, worker.checkpoints)
    const rows = rowsOf(6000)
    cache.write(rows)
    // Dropping the last thousand rows leaves free pages the pre-fix worker would reclaim.
    const kept = rows.slice(0, 5000)
    cache.write(kept)
    await worker.settle()
    const before = inspect(path)

    const reader = new SyncDatabase(path)
    cleanups.push(() => reader.close())
    reader.exec('BEGIN')
    reader.prepare('SELECT count(*) AS n FROM rows').get()
    // Same-size values rewrite every kept row in place: over a thousand WAL frames, no new pages.
    const rewritten = kept.map(({ key }, i) => row(key, `${i}:${'y'.repeat(1000)}`))
    const full = vi.fn(() => rewritten)
    cache.patch(new Map(rewritten.map(({ key, json }) => [key, json])), full)
    await worker.settle()
    // The reader pins the tail: one checkpoint plus one forced catch-up that cannot progress.
    const pinned = {
      catchUps: worker.replies.slice(-2).map(({ catchUp }) => catchUp),
      walPending: inspect(path).walPending
    }

    reader.exec('ROLLBACK')
    cache.patch(new Map([['k0', JSON.stringify('after reader')]]), full)
    await worker.settle()

    // A reclaim from the worker's connection would change data_version: a full main-thread rescan.
    expect(full).not.toHaveBeenCalled()
    expect(before.autoVacuum).toBe(2)
    expect(before.free).toBeGreaterThanOrEqual(64)
    expect(inspect(path)).toEqual({ ...before, walFrames: expect.any(Number), walPending: 0 })
    expect(pinned.catchUps).toEqual([true, false])
    expect(pinned.walPending).toBeGreaterThan(0)
    worker.expectAdmitted()
    expect(storedValues(path)).toEqual([
      'after reader',
      ...rewritten.slice(1).map(({ json }) => JSON.parse(json))
    ])
  })
})
