import {
  existsSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
  compactAndSwapJournalDomainDatabase,
  readJournalVacuumCompactionEligibility
} from './journal-domain-vacuum-compaction'
import {
  checkJournalVacuumDiskSpace,
  journalDomainCompactionBackupPath,
  journalDomainCompactionTempPath,
  recoverInterruptedVacuumCompaction
} from './journal-domain-vacuum-files'
import { JournalSqlActivity } from '../journal-sql-activity'
import { JournalVacuumCompactionPass } from '../journal-vacuum-compaction-pass'
import { runJournalSqlWorkerVacuum } from '../journal-sql-worker-vacuum'
import type { JournalSqlResponse } from '../journal-sql-protocol'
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

  // Simulate post-PR1/PR2 in-place shrinkage leaving internal B-tree fragmentation.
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
  if (derivedCursor !== null) {
    upsert.run(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR, String(derivedCursor))
  }
  if (storedOutputCursor !== null) {
    upsert.run(JOURNAL_STORED_OUTPUT_V2_CURSOR, String(storedOutputCursor))
  }
}

function snapshotStore(db: Database.Database) {
  return {
    items: db
      .prepare(
        'SELECT session_id, epoch, item_id, revision, sequence, payload_json, outline_source_json FROM journal_items ORDER BY rowid'
      )
      .all(),
    records: db
      .prepare('SELECT session_id, record_json FROM agent_session_records ORDER BY session_id')
      .all(),
    chatState: db
      .prepare(
        'SELECT workspace_id, session_id, epoch, last_sequence, highest_fence FROM journal_chat_state ORDER BY session_id'
      )
      .all()
  }
}

describe('journal domain one-time VACUUM INTO compaction and atomic swap', () => {
  it('requires both PR 1 and PR 2 backfill cursors at MAX(rowid), shrinks the file, preserves all data, and runs once only', async () => {
    const stateDirectory = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(stateDirectory)
    const { db } = openJournalDomainDatabase(dbPath)
    let closed = false
    cleanups.push(() => {
      if (!closed) {
        db.close()
      }
    })

    const maxRowId = seedBloatedStore(db, 160)
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()

    // Neither cursor present -> waiting.
    expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'waiting' })

    // Only PR 1 cursor present -> still waiting.
    setBackfillCursors(db, maxRowId, null)
    expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'waiting' })

    // PR 2 cursor behind MAX(rowid) -> still waiting.
    setBackfillCursors(db, maxRowId, maxRowId - 1)
    expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'waiting' })

    // Both cursors at MAX(rowid) -> ready.
    setBackfillCursors(db, maxRowId, maxRowId)
    expect(readJournalVacuumCompactionEligibility(db)).toEqual({ status: 'ready', maxRowId })

    const beforeData = snapshotStore(db)
    const beforeSize = statSync(dbPath).size

    const first = compactAndSwapJournalDomainDatabase({
      db,
      dbPath,
      closeLiveDb: () => {
        db.close()
        closed = true
      },
      hooks: { now: 1_700_000_000_000 }
    })

    expect(first.status).toBe('compacted')
    if (first.status !== 'compacted') {
      throw new Error('expected compacted result')
    }
    expect(first.beforeBytes).toBe(beforeSize)
    expect(first.afterBytes).toBeLessThan(beforeSize / 2)
    expect(existsSync(journalDomainCompactionTempPath(dbPath))).toBe(false)

    // Reopen and verify exact data parity, pragmas, done marker, and one-time-only behavior.
    const reopened = openJournalDomainDatabase(dbPath)
    cleanups.push(() => reopened.db.close())
    expect(reopened.readOnly).toBe(false)
    expect(reopened.db.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }])
    expect(reopened.db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }])
    expect(reopened.db.pragma('user_version', { simple: true })).toBe(2)
    expect(reopened.db.pragma('auto_vacuum', { simple: true })).toBe(2)
    expect(
      reopened.db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_COMPACTION_V1_DONE)
    ).toEqual({ value: '1700000000000' })
    expect(snapshotStore(reopened.db)).toEqual(beforeData)

    // Second run must skip immediately as already-done without touching the DB.
    const second = compactAndSwapJournalDomainDatabase({
      db: reopened.db,
      dbPath,
      closeLiveDb: () => {
        throw new Error('must not close live DB when already compacted')
      }
    })
    expect(second).toEqual({ status: 'already-done' })
  })

  it('skips cleanly on low disk (< 1.25x DB size) on either stateDirectory or separate temp volume', async () => {
    const stateDirectory = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(stateDirectory)
    const { db } = openJournalDomainDatabase(dbPath)
    cleanups.push(() => db.close())

    const maxRowId = seedBloatedStore(db, 80)
    setBackfillCursors(db, maxRowId, maxRowId)
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    const dbBytes = statSync(dbPath).size

    // 1.20x free on stateDirectory -> below 1.25x threshold -> clean skip.
    const lowStateDir = compactAndSwapJournalDomainDatabase({
      db,
      dbPath,
      closeLiveDb: () => {
        throw new Error('must not close live DB on low disk')
      },
      hooks: {
        statfs: () => ({ bavail: Math.floor(dbBytes * 1.2), bsize: 1 })
      }
    })
    expect(lowStateDir.status).toBe('low-disk')
    expect(existsSync(journalDomainCompactionTempPath(dbPath))).toBe(false)
    expect(
      db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_COMPACTION_V1_DONE)
    ).toBeUndefined()

    // Enough space on stateDirectory, but separate temp device has < 1.25x -> clean skip.
    const lowTempDir = compactAndSwapJournalDomainDatabase({
      db,
      dbPath,
      closeLiveDb: () => {
        throw new Error('must not close live DB on low temp disk')
      },
      hooks: {
        tempDirectory: '/fake-separate-tmp',
        stat: (target) =>
          target === '/fake-separate-tmp'
            ? { size: 0, dev: 999_999 }
            : { size: statSync(target).size, dev: 1 },
        statfs: (target) =>
          target === '/fake-separate-tmp'
            ? { bavail: Math.floor(dbBytes * 1.1), bsize: 1 }
            : { bavail: Math.floor(dbBytes * 10), bsize: 1 }
      }
    })
    expect(lowTempDir.status).toBe('low-disk')
    if (lowTempDir.status === 'low-disk') {
      expect(lowTempDir.directory).toBe('/fake-separate-tmp')
    }

    // Separate temp-volume statfs error must fail closed rather than bypass the headroom gate.
    expect(() =>
      checkJournalVacuumDiskSpace(dbPath, stateDirectory, {
        tempDirectory: '/fake-unreadable-tmp',
        stat: (target) =>
          target === '/fake-unreadable-tmp'
            ? { size: 0, dev: 999_999 }
            : { size: statSync(target).size, dev: 1 },
        statfs: (target) => {
          if (target === '/fake-unreadable-tmp') {
            throw Object.assign(new Error('EIO'), { code: 'EIO' })
          }
          return { bavail: Math.floor(dbBytes * 10), bsize: 1 }
        }
      })
    ).toThrow('EIO')
  })

  it('recovers from crash before swap, dead-PID temp files, Windows mid-swap crash, and Windows swap failure', async () => {
    // 1. Crash before swap: abandoned dead-PID temp file cleaned, live-PID temp file preserved.
    const dir1 = tempStateDir()
    const dbPath1 = await initializeJournalDomainDatabase(dir1)
    const { db: db1 } = openJournalDomainDatabase(dbPath1)
    const maxRowId1 = seedBloatedStore(db1, 40)
    setBackfillCursors(db1, maxRowId1, maxRowId1)
    const before1 = snapshotStore(db1)

    expect(() =>
      compactAndSwapJournalDomainDatabase({
        db: db1,
        dbPath: dbPath1,
        closeLiveDb: () => {
          throw new Error('must not close before hook')
        },
        hooks: {
          onBeforeSwap: () => {
            throw new Error('simulated crash before swap')
          }
        }
      })
    ).toThrow('simulated crash before swap')

    // Temp copy deleted, exclusive lock released, live DB still intact & readable by another handle.
    expect(existsSync(journalDomainCompactionTempPath(dbPath1))).toBe(false)
    const externalReader = new Database(dbPath1, { readonly: true, timeout: 0 })
    expect(snapshotStore(externalReader)).toEqual(before1)
    externalReader.close()
    db1.close()

    // Dead-PID leftover temp files removed on init; live-PID file left untouched.
    const deadTemp = journalDomainCompactionTempPath(dbPath1, 999_999_999)
    const liveTemp = journalDomainCompactionTempPath(dbPath1, process.pid)
    writeFileSync(deadTemp, 'abandoned')
    writeFileSync(`${deadTemp}-wal`, 'abandoned-wal')
    writeFileSync(liveTemp, 'live-owner')
    await initializeJournalDomainDatabase(dir1)
    expect(existsSync(deadTemp)).toBe(false)
    expect(existsSync(`${deadTemp}-wal`)).toBe(false)
    expect(existsSync(liveTemp)).toBe(true)

    // 2. Crash mid-swap on Windows (after dbPath -> dbPath.bak, before compactPath -> dbPath).
    const dir2 = tempStateDir()
    const dbPath2 = await initializeJournalDomainDatabase(dir2)
    const { db: db2 } = openJournalDomainDatabase(dbPath2)
    const maxRowId2 = seedBloatedStore(db2, 50)
    setBackfillCursors(db2, maxRowId2, maxRowId2)
    const before2 = snapshotStore(db2)

    expect(() =>
      compactAndSwapJournalDomainDatabase({
        db: db2,
        dbPath: dbPath2,
        closeLiveDb: () => db2.close(),
        hooks: {
          platform: 'win32',
          onAfterWindowsBackup: () => {
            throw new Error('simulated hard crash mid-Windows swap')
          }
        }
      })
    ).toThrow('simulated hard crash mid-Windows swap')

    expect(existsSync(dbPath2)).toBe(false)
    expect(existsSync(journalDomainCompactionBackupPath(dbPath2))).toBe(true)

    // Startup recovery restores .bak -> dbPath with 100% intact data.
    await initializeJournalDomainDatabase(dir2)
    expect(existsSync(dbPath2)).toBe(true)
    expect(existsSync(journalDomainCompactionBackupPath(dbPath2))).toBe(false)
    const restored2 = openJournalDomainDatabase(dbPath2)
    cleanups.push(() => restored2.db.close())
    expect(snapshotStore(restored2.db)).toEqual(before2)

    // 3. Synchronous rename failure on Windows second rename rolls back .bak -> dbPath immediately.
    const dir3 = tempStateDir()
    const dbPath3 = await initializeJournalDomainDatabase(dir3)
    const { db: db3 } = openJournalDomainDatabase(dbPath3)
    const maxRowId3 = seedBloatedStore(db3, 30)
    setBackfillCursors(db3, maxRowId3, maxRowId3)
    const before3 = snapshotStore(db3)

    let renameCalls = 0
    expect(() =>
      compactAndSwapJournalDomainDatabase({
        db: db3,
        dbPath: dbPath3,
        closeLiveDb: () => db3.close(),
        hooks: {
          platform: 'win32',
          rename: (from, to) => {
            renameCalls++
            if (renameCalls === 2) {
              const err = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
              throw err
            }
            renameSync(from, to)
          }
        }
      })
    ).toThrow('EBUSY')

    expect(existsSync(dbPath3)).toBe(true)
    expect(existsSync(journalDomainCompactionBackupPath(dbPath3))).toBe(false)
    const rolledBack3 = openJournalDomainDatabase(dbPath3)
    cleanups.push(() => rolledBack3.db.close())
    expect(snapshotStore(rolledBack3.db)).toEqual(before3)

    // 4. Crash after Windows commit before .bak unlink: init keeps new DB and removes stale .bak.
    const bakPath3 = journalDomainCompactionBackupPath(dbPath3)
    writeFileSync(bakPath3, 'stale-pre-swap-copy')
    recoverInterruptedVacuumCompaction(dbPath3, { platform: 'win32' })
    expect(existsSync(bakPath3)).toBe(false)
    expect(existsSync(dbPath3)).toBe(true)

    // 5. Windows double-rename failure: db -> .bak succeeds, compact -> db AND .bak -> db both fail.
    // Worker must fault without creating an empty DB over `.bak`, preserving user history for next boot.
    const dir4 = tempStateDir()
    const dbPath4 = await initializeJournalDomainDatabase(dir4)
    const opened4 = openJournalDomainDatabase(dbPath4)
    let liveDb4: Database.Database | undefined = opened4.db
    const maxRowId4 = seedBloatedStore(liveDb4, 25)
    setBackfillCursors(liveDb4, maxRowId4, maxRowId4)
    const before4 = snapshotStore(liveDb4)

    let workerFault: unknown
    let reopenCalls = 0
    const replies: JournalSqlResponse[] = []
    let renameAttempt = 0
    await runJournalSqlWorkerVacuum(
      {
        filename: dbPath4,
        getDb: () => liveDb4,
        getReadOnly: () => false,
        getFault: () => workerFault,
        setFault: (error) => {
          workerFault = error
        },
        isClosing: () => false,
        hasActiveWork: () => false,
        closeCheckpoint: async () => {},
        closeLiveDb: () => {
          liveDb4?.close()
          liveDb4 = undefined
        },
        restoreCheckpoint: () => {},
        reopenWriter: () => {
          reopenCalls++
        },
        closePort: () => {},
        reply: (response) => {
          replies.push(response)
        }
      },
      1,
      { type: 'compact-vacuum', now: 1_700_000_002_000 },
      {
        hooks: {
          platform: 'win32',
          rename: (from, to) => {
            renameAttempt++
            if (renameAttempt >= 2) {
              throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
            }
            renameSync(from, to)
          }
        },
        recover: () => {
          // Simulate backup remaining locked during immediate worker reopen attempt.
        }
      }
    )

    expect(reopenCalls).toBe(0)
    expect(workerFault).toBeInstanceOf(Error)
    expect(replies[0]?.type === 'failed' && replies[0].fatal).toBe(true)
    expect(existsSync(dbPath4)).toBe(false)
    expect(existsSync(journalDomainCompactionBackupPath(dbPath4))).toBe(true)

    // Next boot restores `.bak` cleanly with zero data loss.
    await initializeJournalDomainDatabase(dir4)
    expect(existsSync(dbPath4)).toBe(true)
    expect(existsSync(journalDomainCompactionBackupPath(dbPath4))).toBe(false)
    const restored4 = openJournalDomainDatabase(dbPath4)
    cleanups.push(() => restored4.db.close())
    expect(snapshotStore(restored4.db)).toEqual(before4)
  })

  it('aborts cleanly as busy when another SQLite connection holds the database open', async () => {
    const stateDirectory = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(stateDirectory)
    const { db } = openJournalDomainDatabase(dbPath)
    cleanups.push(() => db.close())

    const maxRowId = seedBloatedStore(db, 30)
    setBackfillCursors(db, maxRowId, maxRowId)

    const other = new Database(dbPath, { readonly: true })
    cleanups.push(() => other.close())
    other.prepare('SELECT COUNT(*) FROM journal_items').get()

    const result = compactAndSwapJournalDomainDatabase({
      db,
      dbPath,
      closeLiveDb: () => {
        throw new Error('must not close live DB when external connection is open')
      }
    })
    expect(result).toEqual({ status: 'busy', reason: 'external-connection-open' })
    expect(existsSync(journalDomainCompactionTempPath(dbPath))).toBe(false)
  })

  it('swaps cleanly through JournalSqlDatabase worker + reader pool, respects active sessions, and defers to shutdown', async () => {
    const stateDirectory = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(stateDirectory)
    {
      const { db } = openJournalDomainDatabase(dbPath)
      const maxRowId = seedBloatedStore(db, 140)
      setBackfillCursors(db, maxRowId, maxRowId)
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      db.close()
    }
    const beforeSize = statSync(dbPath).size

    const database = await JournalSqlDatabase.open(stateDirectory, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: (error) => {
        throw error
      },
      vacuumIdleQuiesceMs: 0
    })
    cleanups.push(() => database.close())

    // Warm a reader worker so swap must suspend & recycle readers cleanly.
    expect(await database.sessionEpoch('chat-1')).toBe('epoch-1')
    expect(await database.sessionEpoch('chat-2')).toBe('epoch-2')

    // Active session blocks compaction (never runs during typing or streaming).
    database.setSessionActive('chat-1', true)
    expect(await database.runVacuumCompaction()).toEqual({
      status: 'busy',
      reason: 'active-session'
    })

    // Once idle, compaction runs in the serialized writer, swaps atomically, and reopens cleanly.
    database.setSessionActive('chat-1', false)
    const compacted = await database.runVacuumCompaction({ now: 1_700_000_001_000 })
    expect(compacted.status).toBe('compacted')
    if (compacted.status === 'compacted') {
      expect(compacted.afterBytes).toBeLessThan(beforeSize / 2)
    }

    // Readers and writers continue working transparently against the swapped DB.
    expect(await database.sessionEpoch('chat-1')).toBe('epoch-1')
    expect(await database.sessionEpoch('chat-2')).toBe('epoch-2')
    // Synchronous admission check: a read started right before suspendForSwap blocks suspension atomically.
    const inFlightRead = database.sessionEpoch('chat-1')
    expect(await database.readers.suspendForSwap()).toBeNull()
    expect(await inFlightRead).toBe('epoch-1')
    const reopenedSession = await database.openSession({
      sessionId: 'chat-3',
      workspaceId: 'ws-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    })
    expect(reopenedSession.target.sessionId).toBe('chat-3')
    expect(await database.sessionEpoch('chat-3')).toBe(reopenedSession.target.epoch)
    expect(await database.runVacuumCompaction()).toEqual({ status: 'already-done' })

    // Verify no temp/backup files left behind in stateDirectory.
    const leftovers = readdirSync(stateDirectory).filter(
      (name) => name.startsWith('.journal-domain-compact-') || name.endsWith('.bak')
    )
    expect(leftovers).toEqual([])
  })

  it('defers compaction to shutdown when kept active during runtime', async () => {
    const stateDirectory = tempStateDir()
    const dbPath = await initializeJournalDomainDatabase(stateDirectory)
    {
      const { db } = openJournalDomainDatabase(dbPath)
      const maxRowId = seedBloatedStore(db, 100)
      setBackfillCursors(db, maxRowId, maxRowId)
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      db.close()
    }
    const beforeSize = statSync(dbPath).size

    // Verify pass gates on idle: active session skips runWhenIdle, leaving pendingShutdown=true.
    const activity = new JournalSqlActivity()
    activity.setSessionActive('chat-1', true)
    let compactCalls = 0
    const pass = new JournalVacuumCompactionPass(
      {
        maintain: async () => ({
          kind: 'vacuum-compaction-state' as const,
          status: 'ready' as const,
          maxRowId: 100
        })
      },
      activity,
      async () => {
        compactCalls++
        return { status: 'compacted', beforeBytes: 100, afterBytes: 50, durationMs: 1, swapMs: 1 }
      },
      new AbortController().signal,
      () => {},
      0
    )
    expect(await pass.checkEligibility()).toBe(true)
    await pass.runWhenIdle()
    expect(compactCalls).toBe(0)
    expect(pass.pendingShutdown).toBe(true)

    // Verify finishClose() itself compacts the store at shutdown when never manually compacted.
    const database = await JournalSqlDatabase.open(stateDirectory, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: (error) => {
        throw error
      },
      vacuumIdleQuiesceMs: 0
    })
    database.setSessionActive('chat-1', true)
    expect(await database.sessionEpoch('chat-1')).toBe('epoch-1')
    await database.close()

    expect(statSync(dbPath).size).toBeLessThan(beforeSize / 2)
    // v1.4.265 open sequence: user_version <= 2, WAL mode, ignores extra meta keys, read-write OK.
    const v265Db = new Database(dbPath)
    cleanups.push(() => v265Db.close())
    expect(v265Db.pragma('user_version', { simple: true })).toBe(2)
    expect(v265Db.pragma('auto_vacuum', { simple: true })).toBe(2)
    expect(
      v265Db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_COMPACTION_V1_DONE)
    ).toBeDefined()
    v265Db.pragma('foreign_keys = ON')
    v265Db.pragma('journal_mode = WAL')
    expect(v265Db.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }])
    expect(v265Db.prepare('SELECT COUNT(*) AS c FROM journal_items').get()).toEqual({ c: 100 })
    v265Db
      .prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
      .run('v265-chat', '{"title":"downgrade-write"}')
    expect(
      v265Db
        .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
        .get('v265-chat')
    ).toEqual({ record_json: '{"title":"downgrade-write"}' })
  })
})
