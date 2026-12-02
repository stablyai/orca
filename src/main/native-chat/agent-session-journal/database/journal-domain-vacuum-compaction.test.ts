import {
  existsSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './journal-domain-database'
import { JournalSqlDatabase } from './journal-sql-database'
import {
  JOURNAL_COMPACTION_V1_DONE,
  JOURNAL_DERIVED_JSON_CLEANUP_CURSOR,
  JOURNAL_STORED_OUTPUT_V2_CURSOR,
  applyPendingJournalVacuumSwap,
  prepareJournalVacuumSnapshot,
  readJournalVacuumCompactionEligibility
} from './journal-domain-vacuum-compaction'
import {
  checkJournalVacuumDiskSpace,
  journalDomainCompactionBackupPath,
  journalDomainCompactionTempPath,
  recoverInterruptedVacuumCompaction
} from './journal-domain-vacuum-files'
import {
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  readDatabaseStatRevision,
  readPendingSwapManifest,
  writePendingSwapManifest
} from './journal-domain-vacuum-manifest'
import { JOURNAL_RETIRED_COMPACT_PREFIX } from './journal-domain-vacuum-paths'
import { hasCompactedDatabaseMarker } from './journal-domain-vacuum-verify'
import { JournalSqlActivity } from '../journal-sql-activity'
import { journalVacuumEligibilityReopen } from '../journal-sql-protocol'
import { JournalVacuumCompactionPass } from '../journal-vacuum-compaction-pass'
import { runBackgroundJournalVacuumWorker } from '../journal-vacuum-worker-runner'
import { writeJournalDomainCurrentItem } from '../journal-domain-current-item'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function tempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-vacuum-compaction-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function seedBloatedStore(db: Database.Database, rowCount = 120): number {
  db.exec(`INSERT INTO agent_session_records (session_id, record_json)
    VALUES ('chat-1', '{"title":"Alpha"}'), ('chat-2', '{"title":"Beta"}');
    INSERT INTO journal_chat_state (workspace_id, session_id, epoch, last_sequence, highest_fence)
    VALUES ('ws-1', 'chat-1', 'epoch-1', ${rowCount}, 1), ('ws-1', 'chat-2', 'epoch-2', 2, 1);`)

  const bigPadding = 'x'.repeat(8192)
  db.exec('BEGIN')
  for (let i = 1; i <= rowCount; i++) {
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat-1', epoch: 'epoch-1' },
      {
        item: {
          itemId: `item-${i}`,
          revision: 1,
          sequence: i,
          observedAt: i,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: `kept-${i}-${bigPadding}` }]
          }
        },
        hidden: false,
        ownerFence: 1
      }
    )
  }
  db.exec('COMMIT')

  db.exec('BEGIN')
  db.prepare(
    `UPDATE journal_items
     SET payload_json = json_object('itemId', item_id, 'text', 'kept-' || sequence),
         outline_source_json = NULL`
  ).run()
  db.exec('COMMIT')

  const maxRow = db.prepare('SELECT MAX(rowid) AS max_rowid FROM journal_items').get()
  return Number(maxRow!.max_rowid)
}

function setBackfillCursors(
  db: Database.Database,
  derivedCursor: number | null,
  storedOutputCursor: number | null
): void {
  const upsert = db.prepare(
    'INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)'
  )
  const del = db.prepare('DELETE FROM agent_session_store_meta WHERE key = ?')
  if (derivedCursor === null) {
    del.run(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)
  } else {
    upsert.run(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR, String(derivedCursor))
  }
  if (storedOutputCursor === null) {
    del.run(JOURNAL_STORED_OUTPUT_V2_CURSOR)
  } else {
    upsert.run(JOURNAL_STORED_OUTPUT_V2_CURSOR, String(storedOutputCursor))
  }
}

function snapshotStoreRows(db: Database.Database) {
  return {
    items: db
      .prepare('SELECT item_id, sequence, payload_json FROM journal_items ORDER BY sequence')
      .all(),
    records: db
      .prepare('SELECT session_id, record_json FROM agent_session_records ORDER BY session_id')
      .all(),
    chats: db
      .prepare(
        'SELECT session_id, epoch, last_sequence FROM journal_chat_state ORDER BY session_id'
      )
      .all()
  }
}

/** Stages a valid pending swap directly against a closed DB for startup/crash tests. */
async function stageVerifiedPendingSwap(dbPath: string): Promise<{
  beforeBytes: number
  beforeRows: ReturnType<typeof snapshotStoreRows>
}> {
  const { db } = openJournalDomainDatabase(dbPath)
  const beforeRows = snapshotStoreRows(db)
  const prepared = prepareJournalVacuumSnapshot({ db, dbPath, commitRevision: 0 })
  db.close()
  if (prepared.status !== 'prepared') {
    throw new Error(`expected prepared snapshot, got ${prepared.status}`)
  }
  const doneStamp = '2026-01-01T00:00:00.000Z'
  const outcome = await runBackgroundJournalVacuumWorker({
    sourcePath: dbPath,
    runId: 99,
    doneStamp,
    expectedStatRevision: prepared.statRevision,
    signal: new AbortController().signal
  })
  if (outcome.status !== 'done') {
    throw new Error(`expected worker done, got ${outcome.status}`)
  }
  renameSync(outcome.compactPath, journalDomainPendingCompactPath(dbPath))
  writePendingSwapManifest(dbPath, {
    version: 1,
    compactFile: '.journal-domain-compact-pending.db',
    doneStamp,
    compactSize: outcome.compactSize,
    beforeBytes: prepared.beforeBytes,
    fileRevision: { ...prepared.statRevision, changeCounter: outcome.changeCounter },
    logicalRevision: outcome.logicalRevision
  })
  return { beforeBytes: prepared.beforeBytes, beforeRows }
}

describe('journal domain one-time background VACUUM INTO + startup atomic swap', () => {
  it('gates on both backfill cursors and settles empty or missing-cursor journals without polling', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    const { db } = openJournalDomainDatabase(dbPath)
    try {
      setBackfillCursors(db, 0, 0)
      expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'empty' })

      const maxRowId = seedBloatedStore(db, 10)
      setBackfillCursors(db, null, null)
      expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'missing-cursors' })

      setBackfillCursors(db, maxRowId, null)
      expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'missing-cursors' })

      setBackfillCursors(db, maxRowId, maxRowId - 1)
      expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'waiting' })

      setBackfillCursors(db, maxRowId, maxRowId)
      expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'ready', maxRowId })

      db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
        JOURNAL_COMPACTION_V1_DONE,
        '2026-01-01T00:00:00.000Z'
      )
      expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'done' })
    } finally {
      db.close()
    }

    let missingQueries = 0
    const missingPass = new JournalVacuumCompactionPass(
      dbPath,
      {
        maintain: async () => {
          missingQueries++
          return { kind: 'vacuum-compaction-state', eligibility: { status: 'missing-cursors' } }
        },
        prepareVacuumSnapshot: async () => ({ status: 'not-ready' }),
        stageVacuumSnapshot: async () => false
      },
      new JournalSqlActivity(),
      new AbortController().signal,
      () => {}
    )
    expect(await missingPass.checkEligibility()).toBe(false)
    expect(await missingPass.checkEligibility()).toBe(false)
    expect(await missingPass.checkEligibility()).toBe(false)
    expect(missingQueries).toBe(2)
    // Periodic page-reclaim must NOT defeat missing-cursors settlement across 100 ticks.
    const pageReclaimReopen = journalVacuumEligibilityReopen({
      type: 'maintenance',
      operation: { kind: 'page-reclaim' }
    })
    expect(pageReclaimReopen).toBe('none')
    for (let tick = 0; tick < 100; tick++) {
      missingPass.noteWriterMutation(pageReclaimReopen)
      expect(await missingPass.checkEligibility()).toBe(false)
    }
    expect(missingQueries).toBe(2)
    // A real backfill cursor mutation reopens missing-cursors eligibility.
    const backfillReopen = journalVacuumEligibilityReopen({
      type: 'maintenance',
      operation: { kind: 'derived-json-cleanup' }
    })
    expect(backfillReopen).toBe('backfill')
    missingPass.noteWriterMutation(backfillReopen)
    expect(await missingPass.checkEligibility()).toBe(false)
    expect(missingQueries).toBe(3)

    // Empty journal settles after 1 check; periodic page-reclaim never reopens it across 100 ticks.
    let emptyQueries = 0
    const emptyPass = new JournalVacuumCompactionPass(
      dbPath,
      {
        maintain: async () => {
          emptyQueries++
          return { kind: 'vacuum-compaction-state', eligibility: { status: 'empty' } }
        },
        prepareVacuumSnapshot: async () => ({ status: 'not-ready' }),
        stageVacuumSnapshot: async () => false
      },
      new JournalSqlActivity(),
      new AbortController().signal,
      () => {}
    )
    expect(await emptyPass.checkEligibility()).toBe(false)
    for (let tick = 0; tick < 100; tick++) {
      emptyPass.noteWriterMutation(pageReclaimReopen)
      expect(await emptyPass.checkEligibility()).toBe(false)
    }
    expect(emptyQueries).toBe(1)
    emptyPass.noteWriterMutation('write')
    expect(await emptyPass.checkEligibility()).toBe(false)
    expect(emptyQueries).toBe(2)

    // Waiting after finished backfills + new append settles (0 steady-idle RPCs) and recovers on backfill.
    let waitingQueries = 0
    let waitingStatus: 'waiting' | 'ready' = 'waiting'
    const waitingPass = new JournalVacuumCompactionPass(
      dbPath,
      {
        maintain: async () => {
          waitingQueries++
          return {
            kind: 'vacuum-compaction-state',
            eligibility:
              waitingStatus === 'ready' ? { status: 'ready', maxRowId: 11 } : { status: 'waiting' }
          }
        },
        prepareVacuumSnapshot: async () => ({ status: 'not-ready' }),
        stageVacuumSnapshot: async () => false
      },
      new JournalSqlActivity(),
      new AbortController().signal,
      () => {}
    )
    expect(await waitingPass.checkEligibility()).toBe(false)
    for (let tick = 0; tick < 100; tick++) {
      waitingPass.noteWriterMutation('none')
      waitingPass.noteWriterMutation('write')
      expect(await waitingPass.checkEligibility()).toBe(false)
    }
    expect(waitingQueries).toBe(1)
    waitingStatus = 'ready'
    waitingPass.noteWriterMutation('backfill')
    expect(await waitingPass.checkEligibility()).toBe(true)
    expect(waitingQueries).toBe(2)
  })

  it('enforces the 1.25x free-disk gate on DB and separate temp volumes (fail-closed)', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    const { db } = openJournalDomainDatabase(dbPath)
    try {
      seedBloatedStore(db, 15)
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    } finally {
      db.close()
    }
    const size = statSync(dbPath).size
    const required = Math.ceil(size * 1.25)

    const lowDb = checkJournalVacuumDiskSpace(dbPath, dir, {
      statfs: () => ({ bavail: required - 1, bsize: 1 }),
      stat: () => ({ size, dev: 1 })
    })
    expect(lowDb.ok).toBe(false)

    const lowTemp = checkJournalVacuumDiskSpace(dbPath, dir, {
      tempDirectory: '/separate-tmp',
      stat: (p) => ({ size, dev: p === '/separate-tmp' ? 2 : 1 }),
      statfs: (p) => ({ bavail: p === '/separate-tmp' ? required - 1 : required * 4, bsize: 1 })
    })
    expect(lowTemp.ok).toBe(false)
    if (!lowTemp.ok) {
      expect(lowTemp.directory).toBe('/separate-tmp')
    }

    expect(() =>
      checkJournalVacuumDiskSpace(dbPath, dir, {
        tempDirectory: '/unreadable-tmp',
        stat: (p) => {
          if (p === '/unreadable-tmp') {
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
          }
          return { size, dev: 1 }
        },
        statfs: () => ({ bavail: required * 4, bsize: 1 })
      })
    ).toThrow('EACCES')

    expect(() =>
      checkJournalVacuumDiskSpace(dbPath, dir, {
        stat: (p) => {
          if (p.endsWith('-wal')) {
            throw Object.assign(new Error('EACCES-wal'), { code: 'EACCES' })
          }
          return { size, dev: 1 }
        },
        statfs: () => ({ bavail: required * 4, bsize: 1 })
      })
    ).toThrow('EACCES-wal')

    expect(() =>
      checkJournalVacuumDiskSpace(dbPath, dir, {
        tempDirectory: '/unreadable-tmp',
        stat: (p) => ({ size, dev: p === '/unreadable-tmp' ? 2 : 1 }),
        statfs: (p) => {
          if (p === '/unreadable-tmp') {
            throw new Error('EACCES')
          }
          return { bavail: required * 4, bsize: 1 }
        }
      })
    ).toThrow('EACCES')

    const enough = checkJournalVacuumDiskSpace(dbPath, dir, {
      statfs: () => ({ bavail: required, bsize: 1 }),
      stat: (p) => {
        if (p.endsWith('-wal')) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
        return { size, dev: 1 }
      }
    })
    expect(enough.ok).toBe(true)
  })

  it('stages a pending swap in a background read-only process while idle, never swaps in teardown, and swaps atomically on next launch', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    let beforeRows: ReturnType<typeof snapshotStoreRows>
    let beforeBytes: number
    {
      const { db } = openJournalDomainDatabase(dbPath)
      try {
        const maxRowId = seedBloatedStore(db, 140)
        setBackfillCursors(db, maxRowId, maxRowId)
        db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
        beforeRows = snapshotStoreRows(db)
      } finally {
        db.close()
      }
      beforeBytes = statSync(dbPath).size
    }

    const errors: unknown[] = []
    const store = await JournalSqlDatabase.open(dir, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: (error) => errors.push(error),
      vacuumCompaction: { idleQuiesceMs: 0 }
    })
    await store.startMaintenance()
    await vi.waitFor(
      () => expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(true),
      {
        timeout: 15_000
      }
    )

    // Live DB is untouched during the session; pending swap sits beside it.
    expect(statSync(dbPath).size).toBe(beforeBytes)
    expect(existsSync(journalDomainPendingCompactPath(dbPath))).toBe(true)

    // Calling requestSweep() while a pending swap is staged must NOT spin the event loop.
    store.requestSweep()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(true)

    // Teardown does NOT swap; it closes cleanly leaving the pending swap for next launch.
    await store.close()
    expect(statSync(dbPath).size).toBe(beforeBytes)
    expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(true)
    expect(errors).toEqual([])

    // Next launch swaps atomically BEFORE opening the live DB.
    await initializeJournalDomainDatabase(dir)
    const afterBytes = statSync(dbPath).size
    expect(afterBytes).toBeLessThan(beforeBytes * 0.5)
    expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(false)
    expect(existsSync(journalDomainPendingCompactPath(dbPath))).toBe(false)

    // Verify swapped DB integrity, row parity, and v1.4.265 read-write compatibility.
    const v14265 = new Database(dbPath)
    try {
      expect(v14265.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }])
      expect(Number(v14265.pragma('user_version', { simple: true }))).toBe(2)
      expect(Number(v14265.pragma('auto_vacuum', { simple: true }))).toBe(2)
      expect(snapshotStoreRows(v14265)).toEqual(beforeRows)
      expect(hasCompactedDatabaseMarker(dbPath)).toBe(true)
      v14265
        .prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
        .run('chat-after-downgrade', '{"title":"v1.4.265"}')
      expect(
        v14265
          .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
          .get('chat-after-downgrade')
      ).toEqual({ record_json: '{"title":"v1.4.265"}' })
    } finally {
      v14265.close()
    }

    // Runs at most once, and post-open async cleanup reaps the retired pre-swap hardlink.
    const secondLaunch = await JournalSqlDatabase.open(dir, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: (error) => errors.push(error),
      vacuumCompaction: { idleQuiesceMs: 0 }
    })
    await vi.waitFor(
      () =>
        expect(
          readdirSync(dir).filter((name) => name.startsWith(JOURNAL_RETIRED_COMPACT_PREFIX))
        ).toEqual([]),
      { timeout: 10_000 }
    )
    await secondLaunch.startMaintenance()
    await secondLaunch.close()
    expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(false)
    expect(errors).toEqual([])
  })

  it('aborts in-flight worker on live write, settles cleanly on spawn failure, and bounds retries per launch', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    const { db } = openJournalDomainDatabase(dbPath)
    try {
      const maxRowId = seedBloatedStore(db, 30)
      setBackfillCursors(db, maxRowId, maxRowId)
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    } finally {
      db.close()
    }
    const rev = readDatabaseStatRevision(dbPath)!.revision

    // Spawn failure (ENOENT) must settle immediately without hanging maintenance or shutdown.
    const spawnErrors: unknown[] = []
    let resumedAfterSpawnError = 0
    const spawnFailPass = new JournalVacuumCompactionPass(
      dbPath,
      {
        maintain: async () => ({
          kind: 'vacuum-compaction-state',
          eligibility: { status: 'ready', maxRowId: 30 }
        }),
        prepareVacuumSnapshot: async () => ({
          status: 'prepared',
          commitRevision: 1,
          dataVersion: 1,
          statRevision: rev,
          beforeBytes: Number(rev.size)
        }),
        stageVacuumSnapshot: async () => false
      },
      new JournalSqlActivity(),
      new AbortController().signal,
      (error) => spawnErrors.push(error),
      {
        idleQuiesceMs: 0,
        maxAttemptsPerLaunch: 1,
        onResume: () => {
          resumedAfterSpawnError++
        },
        runWorker: (params) =>
          runBackgroundJournalVacuumWorker({
            ...params,
            program: join(dir, 'missing-node-executable')
          })
      }
    )
    await spawnFailPass.runWhenIdle()
    expect(spawnFailPass.isInFlight).toBe(false)
    expect(spawnErrors.length).toBe(1)
    expect(resumedAfterSpawnError).toBe(1)

    // Live write mid-run aborts immediately and enforces per-launch attempt cap.
    let workerCalls = 0
    let abortedCalls = 0
    const pass = new JournalVacuumCompactionPass(
      dbPath,
      {
        maintain: async () => ({
          kind: 'vacuum-compaction-state',
          eligibility: { status: 'ready', maxRowId: 30 }
        }),
        prepareVacuumSnapshot: async () => ({
          status: 'prepared',
          commitRevision: workerCalls,
          dataVersion: 1,
          statRevision: rev,
          beforeBytes: Number(rev.size)
        }),
        stageVacuumSnapshot: async () => false
      },
      new JournalSqlActivity(),
      new AbortController().signal,
      () => {},
      {
        idleQuiesceMs: 0,
        retryBackoffMs: 0,
        maxAttemptsPerLaunch: 2,
        runWorker: ({ signal }) => {
          workerCalls++
          return new Promise((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                abortedCalls++
                resolve({ status: 'aborted' })
              },
              { once: true }
            )
            queueMicrotask(() => pass.noteWriterMutation())
          })
        }
      }
    )

    await pass.runWhenIdle()
    expect(workerCalls).toBe(1)
    expect(abortedCalls).toBe(1)
    expect(pass.hasPendingSwap).toBe(false)

    await pass.runWhenIdle()
    expect(workerCalls).toBe(2)
    expect(abortedCalls).toBe(2)

    await pass.runWhenIdle()
    expect(workerCalls).toBe(2)

    // Real child abort cleans up this run's temp DB + sidecars after child exit without touching others.
    const realAbortDir = tempStateDir()
    const realAbortDb = await initializeJournalDomainDatabase(realAbortDir)
    const realRev = readDatabaseStatRevision(realAbortDb)!.revision
    const runArtifactPrefix = `.journal-domain-compact-999999-${process.pid}-777.db`
    const unrelatedArtifact = `.journal-domain-compact-999999-${process.pid}-888.db`
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      writeFileSync(join(realAbortDir, `${runArtifactPrefix}${suffix}`), 'partial')
    }
    writeFileSync(join(realAbortDir, unrelatedArtifact), 'other-run')

    const realAbort = new AbortController()
    const realPromise = runBackgroundJournalVacuumWorker({
      sourcePath: realAbortDb,
      runId: 777,
      doneStamp: '2026-01-01T00:00:00.000Z',
      expectedStatRevision: realRev,
      signal: realAbort.signal
    })
    queueMicrotask(() => realAbort.abort())
    const realOutcome = await realPromise
    expect(realOutcome).toEqual({ status: 'aborted' })
    expect(
      readdirSync(realAbortDir).filter((name) => name.startsWith('.journal-domain-compact-'))
    ).toEqual([unrelatedArtifact])
  })

  it('discards pending swap on late live write or external write before next launch', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    {
      const { db } = openJournalDomainDatabase(dbPath)
      try {
        const maxRowId = seedBloatedStore(db, 60)
        setBackfillCursors(db, maxRowId, maxRowId)
        db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      } finally {
        db.close()
      }
    }

    // Part A: Live write after pending swap was staged discards it immediately.
    const store = await JournalSqlDatabase.open(dir, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: () => {},
      vacuumCompaction: { idleQuiesceMs: 0, maxAttemptsPerLaunch: 1 }
    })
    await store.startMaintenance()
    await vi.waitFor(
      () => expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(true),
      {
        timeout: 15_000
      }
    )

    await store.openSession({
      sessionId: 'chat-late',
      workspaceId: 'ws-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: null
    })
    await vi.waitFor(() => expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(false))
    expect(existsSync(journalDomainPendingCompactPath(dbPath))).toBe(false)
    await store.close()

    await initializeJournalDomainDatabase(dir)
    {
      const { db } = openJournalDomainDatabase(dbPath)
      try {
        expect(
          db
            .prepare('SELECT session_id FROM journal_chat_state WHERE session_id=?')
            .get('chat-late')
        ).toEqual({ session_id: 'chat-late' })
      } finally {
        db.close()
      }
    }

    // Part B: External writer modifies DB after shutdown; even if mtime/size are forged back,
    // startup detects the logical revision change (via immutable=1) and discards the pending swap.
    await stageVerifiedPendingSwap(dbPath)
    const manifestBefore = readPendingSwapManifest(dbPath)!
    const origStat = statSync(dbPath)

    const external = new Database(dbPath)
    try {
      external
        .prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
        .run('chat-external', '{"title":"External"}')
      external.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    } finally {
      external.close()
    }
    utimesSync(dbPath, origStat.atime, origStat.mtime)
    expect(readPendingSwapManifest(dbPath)).toEqual(manifestBefore)

    const applyResult = applyPendingJournalVacuumSwap(dbPath)
    expect(applyResult.status).toBe('discarded')
    expect(existsSync(journalDomainPendingManifestPath(dbPath))).toBe(false)
    expect(existsSync(journalDomainPendingCompactPath(dbPath))).toBe(false)

    const verify = new Database(dbPath, { readonly: true })
    try {
      expect(
        verify
          .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
          .get('chat-external')
      ).toEqual({ record_json: '{"title":"External"}' })
    } finally {
      verify.close()
    }
  })

  it('recovers dead-PID temps, excludes busy POSIX writers, keeps Windows canonical path intact, and uses O(1) revision seeks', async () => {
    const dir = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(dir)
    {
      const { db } = openJournalDomainDatabase(dbPath)
      try {
        const maxRowId = seedBloatedStore(db, 40)
        setBackfillCursors(db, maxRowId, maxRowId)
        db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      } finally {
        db.close()
      }
    }

    // 1. Dead-PID temps and unmanifested pending copies are removed while live-PID temps stay.
    const deadTemp = journalDomainCompactionTempPath(dbPath, 999_999, 1)
    const liveTemp = journalDomainCompactionTempPath(dbPath, process.pid, 2)
    const orphanedPending = journalDomainPendingCompactPath(dbPath)
    writeFileSync(deadTemp, 'abandoned')
    writeFileSync(`${deadTemp}-wal`, 'abandoned-wal')
    writeFileSync(liveTemp, 'active')
    writeFileSync(orphanedPending, 'orphaned-pending-copy')
    recoverInterruptedVacuumCompaction(dbPath, {
      verifyBeforeRemovingBackup: hasCompactedDatabaseMarker
    })
    expect(existsSync(deadTemp)).toBe(false)
    expect(existsSync(`${deadTemp}-wal`)).toBe(false)
    expect(existsSync(orphanedPending)).toBe(false)
    expect(existsSync(liveTemp)).toBe(true)
    rmSync(liveTemp, { force: true })

    // 2. Active external SQLite transaction blocks startup swap cleanly on POSIX without data loss.
    const { beforeRows } = await stageVerifiedPendingSwap(dbPath)
    if (process.platform !== 'win32') {
      const externalBusy = new Database(dbPath)
      try {
        externalBusy.exec('BEGIN IMMEDIATE')
        externalBusy
          .prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
          .run('chat-busy-tx', '{"title":"Held"}')
        const busyResult = applyPendingJournalVacuumSwap(dbPath)
        expect(busyResult).toEqual({ status: 'discarded', reason: 'database-busy' })
        externalBusy.exec('COMMIT')
        externalBusy.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
        externalBusy
          .prepare('DELETE FROM agent_session_records WHERE session_id = ?')
          .run('chat-busy-tx')
        externalBusy.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      } finally {
        externalBusy.close()
      }
    }

    // 3. Windows isolation failure (EBUSY) never moves dbPath away.
    await stageVerifiedPendingSwap(dbPath)
    const bakPath = journalDomainCompactionBackupPath(dbPath)
    const directBusyResult = applyPendingJournalVacuumSwap(dbPath, {
      platform: 'win32',
      rename: () => {
        throw Object.assign(new Error('EBUSY simulated lock'), { code: 'EBUSY' })
      }
    })
    expect(directBusyResult).toEqual({ status: 'discarded', reason: 'swap-failed' })
    expect(existsSync(dbPath)).toBe(true)
    expect(existsSync(bakPath)).toBe(false)

    // 4. Pre-existing .bak with missing dbPath restores cleanly on startup; unverified .bak stays.
    renameSync(dbPath, bakPath)
    await initializeJournalDomainDatabase(dir)
    expect(existsSync(dbPath)).toBe(true)
    expect(existsSync(bakPath)).toBe(false)

    const recovered = new Database(dbPath)
    try {
      expect(recovered.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }])
      expect(snapshotStoreRows(recovered)).toEqual(beforeRows)
      // Verify all 5 O(1) logical-revision queries use B-tree seeks (no full table SCAN).
      for (const table of [
        'journal_items',
        'agent_session_records',
        'journal_chat_state',
        'journal_events',
        'agent_session_store_meta'
      ]) {
        const plan = recovered
          .prepare(`EXPLAIN QUERY PLAN SELECT MAX(rowid) AS m FROM ${table}`)
          .all()
        expect(JSON.stringify(plan)).not.toContain('SCAN')
      }
    } finally {
      recovered.close()
    }

    writeFileSync(bakPath, 'precious-backup')
    recoverInterruptedVacuumCompaction(dbPath, {
      verifyBeforeRemovingBackup: hasCompactedDatabaseMarker
    })
    expect(existsSync(bakPath)).toBe(true)
    rmSync(bakPath, { force: true })
  })
})
