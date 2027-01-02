import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb, type OrchestrationDbOptions } from '../orchestration-db'
import { SCHEMA_VERSION } from '../contract-constants'
import {
  ORCHESTRATION_DB_OPTIMIZE_PRAGMAS_SQL,
  ORCHESTRATION_DB_SESSION_PRAGMAS_SQL
} from '../orchestration-db-pragmas'
import {
  prepareOrchestrationSchema,
  readOrchestrationSchemaFingerprint,
  type OrchestrationSchemaFingerprint
} from '../schema/prepare-orchestration-schema'
import {
  cancelOrchestrationSchemaPreparation,
  prepareOrchestrationSchemaOffMain,
  takePreparedOrchestrationSchema,
  type OrchestrationSchemaPrepWorker
} from './orchestration-schema-prep-client'
import { prepareOrchestrationSchemaInWorker } from './orchestration-schema-prep-entry'

type Listener = (...args: unknown[]) => void

class FakeWorker {
  terminated = 0
  private readonly listeners = new Map<string, Set<Listener>>()

  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  off(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  unref(): void {}

  terminate(): Promise<number> {
    this.terminated += 1
    queueMicrotask(() => this.emit('exit', 0))
    return Promise.resolve(0)
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of Array.from(this.listeners.get(event) ?? [])) {
      listener(...args)
    }
  }
}

function asPrepWorker(worker: FakeWorker): OrchestrationSchemaPrepWorker {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake only needs the worker events and methods the client uses.
  return worker as unknown as OrchestrationSchemaPrepWorker
}

let dir: string | undefined
const createdDbs: OrchestrationDb[] = []

afterEach(() => {
  cancelOrchestrationSchemaPreparation()
  for (const db of createdDbs.splice(0)) {
    db.close()
  }
  if (dir) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    dir = undefined
  }
})

function openDb(path: string, options?: OrchestrationDbOptions): OrchestrationDb {
  const db = new OrchestrationDb(path, options)
  createdDbs.push(db)
  return db
}

function closeDb(db: OrchestrationDb): void {
  const index = createdDbs.indexOf(db)
  if (index !== -1) {
    createdDbs.splice(index, 1)
  }
  db.close()
}

describe('orchestration schema preparation worker', () => {
  it('prepares an existing older database and returns its verified fingerprint', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-schema-prep-'))
    const path = join(dir, 'orchestration.db')
    closeDb(openDb(path))
    const raw = new Database(path)
    try {
      raw.exec('DELETE FROM worker_dock_backfill')
      raw.pragma('user_version = 55')
    } finally {
      raw.close()
    }

    const result = prepareOrchestrationSchemaInWorker(path)
    expect(result.type).toBe('prepared')
    if (result.type !== 'prepared') {
      throw new Error('expected a prepared response')
    }
    expect(result.fingerprint.userVersion).toBe(58)
    const check = new Database(path)
    try {
      expect(Number(check.pragma('user_version', { simple: true }))).toBe(58)
      expect(check.prepare('SELECT 1 FROM worker_dock_backfill').get()).toEqual({ 1: 1 })
    } finally {
      check.close()
    }
  })

  it('keeps schema versions stable across repeated schema preparation', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-schema-stable-'))
    const path = join(dir, 'orchestration.db')
    closeDb(openDb(path))
    const raw = new Database(path)
    try {
      const first = prepareOrchestrationSchema(raw)
      expect(first.userVersion).toBe(SCHEMA_VERSION)
      expect(prepareOrchestrationSchema(raw)).toEqual(first)
    } finally {
      raw.close()
    }
  })

  it('moves removed-work coverage when capture triggers are stale or the coverage row is missing', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-schema-coverage-'))
    const path = join(dir, 'orchestration.db')
    closeDb(openDb(path))
    const raw = new Database(path)
    try {
      raw.exec(
        "UPDATE removed_orchestration_work_coverage SET recorded_since = '2000-01-01 00:00:00'"
      )
      raw.exec('DROP TRIGGER trg_worker_dispatches_record_removed_work')
      raw.exec(
        'CREATE TRIGGER trg_worker_dispatches_record_removed_work AFTER DELETE ON worker_dispatches BEGIN SELECT 1; END'
      )
      prepareOrchestrationSchema(raw)
      expect(
        raw.prepare('SELECT recorded_since FROM removed_orchestration_work_coverage').get()
      ).not.toEqual({ recorded_since: '2000-01-01 00:00:00' })

      raw.exec('DELETE FROM removed_orchestration_work_coverage')
      prepareOrchestrationSchema(raw)
      expect(raw.prepare('SELECT 1 FROM removed_orchestration_work_coverage').get()).toEqual({
        1: 1
      })
    } finally {
      raw.close()
    }
  })

  it('skips missing and empty files without creating them', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-schema-skip-'))
    const missing = join(dir, 'missing.db')
    expect(prepareOrchestrationSchemaInWorker(missing)).toEqual({ type: 'skipped' })
    expect(existsSync(missing)).toBe(false)

    const empty = join(dir, 'empty.db')
    const raw = new Database(empty)
    raw.close()
    expect(prepareOrchestrationSchemaInWorker(empty)).toEqual({ type: 'skipped' })
    expect(prepareOrchestrationSchemaInWorker(':memory:')).toEqual({ type: 'skipped' })
  })
})

describe('orchestration schema preparation client', () => {
  let counter = 0
  const uniquePath = (label: string): string => `${label}-${process.pid}-${++counter}`

  it('runs a preparation single-flight per database path', async () => {
    const path = uniquePath('single-flight')
    const worker = new FakeWorker()
    const spawn = vi.fn(() => asPrepWorker(worker))
    const fingerprint: OrchestrationSchemaFingerprint = { userVersion: 58, schemaVersion: 12 }

    const first = prepareOrchestrationSchemaOffMain(path, { spawn })
    const second = prepareOrchestrationSchemaOffMain(path, { spawn })
    expect(second).toBe(first)
    expect(spawn).toHaveBeenCalledTimes(1)

    worker.emit('message', { type: 'prepared', fingerprint })
    await expect(first).resolves.toEqual(fingerprint)

    const next = prepareOrchestrationSchemaOffMain(path, { spawn })
    expect(spawn).toHaveBeenCalledTimes(2)
    worker.emit('message', { type: 'skipped' })
    await expect(next).resolves.toBeNull()
  })

  it('falls back on worker failure, malformed reply, timeout and cancellation', async () => {
    const failing = new FakeWorker()
    const failure = prepareOrchestrationSchemaOffMain(uniquePath('failure'), {
      spawn: () => asPrepWorker(failing)
    })
    failing.emit('error', new Error('worker failed'))
    await expect(failure).resolves.toBeNull()
    expect(failing.terminated).toBe(1)

    const malformed = new FakeWorker()
    const invalid = prepareOrchestrationSchemaOffMain(uniquePath('malformed'), {
      spawn: () => asPrepWorker(malformed)
    })
    malformed.emit('message', { type: 'prepared', fingerprint: { userVersion: '58' } })
    await expect(invalid).resolves.toBeNull()

    const staleVersion = new FakeWorker()
    const stale = prepareOrchestrationSchemaOffMain(uniquePath('stale-version'), {
      spawn: () => asPrepWorker(staleVersion)
    })
    staleVersion.emit('message', {
      type: 'prepared',
      fingerprint: { userVersion: SCHEMA_VERSION - 1, schemaVersion: 12 }
    })
    await expect(stale).resolves.toBeNull()

    const timedOut = new FakeWorker()
    const timeout = prepareOrchestrationSchemaOffMain(uniquePath('timeout'), {
      timeoutMs: 20,
      spawn: () => asPrepWorker(timedOut)
    })
    await expect(timeout).resolves.toBeNull()
    expect(timedOut.terminated).toBe(1)

    const cancelledPath = uniquePath('cancel')
    const cancelled = new FakeWorker()
    const cancellation = prepareOrchestrationSchemaOffMain(cancelledPath, {
      spawn: () => asPrepWorker(cancelled)
    })
    cancelOrchestrationSchemaPreparation(cancelledPath)
    await expect(cancellation).resolves.toBeNull()
    expect(cancelled.terminated).toBe(1)

    const lateReplyPath = uniquePath('late-reply')
    const lateReplyWorker = new FakeWorker()
    const pendingTerminate = Promise.withResolvers<number>()
    lateReplyWorker.terminate = () => {
      lateReplyWorker.terminated += 1
      return pendingTerminate.promise
    }
    const lateReply = prepareOrchestrationSchemaOffMain(lateReplyPath, {
      spawn: () => asPrepWorker(lateReplyWorker)
    })
    cancelOrchestrationSchemaPreparation(lateReplyPath)
    lateReplyWorker.emit('message', {
      type: 'prepared',
      fingerprint: { userVersion: SCHEMA_VERSION, schemaVersion: 42 }
    })
    pendingTerminate.resolve(0)
    await expect(lateReply).resolves.toBeNull()
    expect(takePreparedOrchestrationSchema(lateReplyPath)).toBeUndefined()
  })

  it('caches a prepared fingerprint one-shot for consumption by the first open', async () => {
    const path = uniquePath('cached-handoff')
    const worker = new FakeWorker()
    const promise = prepareOrchestrationSchemaOffMain(path, {
      spawn: () => asPrepWorker(worker)
    })
    const expected = { userVersion: SCHEMA_VERSION, schemaVersion: 99 }
    worker.emit('message', { type: 'prepared', fingerprint: expected })
    await expect(promise).resolves.toEqual(expected)
    expect(takePreparedOrchestrationSchema(path)).toEqual(expected)
    expect(takePreparedOrchestrationSchema(path)).toBeUndefined()
  })

  it('never spawns for an in-memory database', async () => {
    const spawn = vi.fn(() => asPrepWorker(new FakeWorker()))
    await expect(prepareOrchestrationSchemaOffMain(':memory:', { spawn })).resolves.toBeNull()
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('OrchestrationDb preinitialized schema', () => {
  it('skips persistent setup only on an exact fingerprint match and falls back on mismatch', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-preinitialized-'))
    const path = join(dir, 'orchestration.db')
    closeDb(openDb(path))

    const raw = new Database(path)
    let prepared: OrchestrationSchemaFingerprint
    try {
      raw.exec('DELETE FROM worker_dock_backfill')
      // The worker runs the optimize pragmas after schema work, so its fingerprint includes that schema version.
      raw.exec(ORCHESTRATION_DB_SESSION_PRAGMAS_SQL)
      raw.exec(ORCHESTRATION_DB_OPTIMIZE_PRAGMAS_SQL)
      prepared = readOrchestrationSchemaFingerprint(raw)
    } finally {
      raw.close()
    }

    const matched = openDb(path, { preinitialized: prepared })
    expect(matched.db.prepare('SELECT 1 FROM worker_dock_backfill').get()).toBeUndefined()
    closeDb(matched)

    const mismatched = openDb(path, {
      preinitialized: { ...prepared, schemaVersion: prepared.schemaVersion + 1 }
    })
    expect(mismatched.db.prepare('SELECT 1 FROM worker_dock_backfill').get()).toEqual({ 1: 1 })
  })

  it('does not skip persistent setup when user_version is not the current schema version', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-stale-version-'))
    const path = join(dir, 'orchestration.db')
    closeDb(openDb(path))

    const raw = new Database(path)
    let prepared: OrchestrationSchemaFingerprint
    try {
      raw.exec('DELETE FROM worker_dock_backfill')
      raw.pragma(`user_version = ${SCHEMA_VERSION - 1}`)
      raw.exec(ORCHESTRATION_DB_SESSION_PRAGMAS_SQL)
      raw.exec(ORCHESTRATION_DB_OPTIMIZE_PRAGMAS_SQL)
      prepared = readOrchestrationSchemaFingerprint(raw)
    } finally {
      raw.close()
    }
    expect(prepared.userVersion).toBe(SCHEMA_VERSION - 1)

    const db = openDb(path, { preinitialized: prepared })
    expect(Number(db.db.pragma('user_version', { simple: true }))).toBe(SCHEMA_VERSION)
    expect(db.db.prepare('SELECT 1 FROM worker_dock_backfill').get()).toEqual({ 1: 1 })
  })

  it('ignores a preinitialized fingerprint for an in-memory database', () => {
    const db = openDb(':memory:', { preinitialized: { userVersion: 0, schemaVersion: 0 } })
    expect(Number(db.db.pragma('user_version', { simple: true }))).toBe(58)
  })
})
