import { once } from 'node:events'
import { mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { clearOrcaJournalDiscoveryCache } from './session-scanner-orca-journal-discovery-cache'
import {
  handleOrcaJournalSqliteRequest,
  ORCA_JOURNAL_DISCOVERY_PAGE_SIZE,
  readOrcaJournalDiscoveryRows
} from './session-scanner-orca-journal-sqlite-dispatch'
import { OrcaJournalSqliteWorkerClient } from './session-scanner-orca-journal-worker'

const tempDirs: string[] = []
let workerBundleDir = ''
let workerBundlePath = ''

/** Discovery reads the clock before each page, so an armed worker stops there with its database open. */
const PAUSE_BEFORE_PAGE = `{
  const { parentPort, workerData } = require('node:worker_threads')
  const now = performance.now.bind(performance)
  performance.now = () => {
    if (Atomics.compareExchange(workerData.pause, 0, 1, 2) === 1) {
      parentPort.postMessage({ id: -1, paused: true })
      Atomics.wait(workerData.pause, 0, 2)
    }
    return now()
  }
}`

beforeAll(async () => {
  const { build, stop: stopEsbuild } = await import('esbuild')
  workerBundleDir = mkdtempSync(join(tmpdir(), 'orca-foreign-sqlite-worker-'))
  try {
    await build({
      entryPoints: [resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')],
      outdir: workerBundleDir,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      banner: { js: PAUSE_BEFORE_PAGE },
      logLevel: 'silent'
    })
  } finally {
    await stopEsbuild()
  }
  workerBundlePath = join(workerBundleDir, 'foreign-sqlite-reader-entry.js')
})

afterAll(() => {
  if (workerBundleDir) {
    rmSync(workerBundleDir, { recursive: true, force: true })
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearOrcaJournalDiscoveryCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedMultiPageJournal(dbPath: string, totalChats: number): void {
  const db = new Database(dbPath)
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    const insertRecord = db.prepare(
      'INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)'
    )
    const insertState = db.prepare(
      `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    )
    const insertItem = db.prepare(
      `INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
        owner_fence, hidden, root, kind, message_role, context_clear, payload_json
      ) VALUES (?, ?, ?, ?, 1, ?, 0, 1, 0, 1, ?, ?, ?, '{}')`
    )
    const insertMeta = db.prepare('INSERT INTO agent_session_store_meta(key, value) VALUES (?, ?)')
    const base = agentSessionRecordFixture()

    db.exec('BEGIN')
    for (let i = 0; i < totalChats; i++) {
      const sessionId = `session-${String(i).padStart(4, '0')}`
      const remote = i % 17 === 0
      const forgotten = i % 19 === 0
      const empty = i % 23 === 0
      const cleared = i % 29 === 0
      const record = {
        ...base,
        sessionId,
        provider: i % 2 === 0 ? 'devin' : 'cursor',
        createdAt: 1_775_000_000_000 + i,
        updatedAt: 1_775_000_100_000 + i,
        location: {
          executionHostId: remote ? 'ssh:remote' : 'local',
          wslDistro: null,
          workspaceId: `/repo/ws-${i}`,
          workspaceKind: 'git-worktree'
        }
      }
      insertRecord.run(sessionId, JSON.stringify(record))
      insertState.run(sessionId, `/repo/ws-${i}`, 'epoch-1', empty ? 0 : 2, 1_775_000_200_000 + i)
      if (forgotten) {
        insertMeta.run(`journal.forgotten-chat:${sessionId}`, '{}')
      }
      if (!empty) {
        insertItem.run(sessionId, 'epoch-1', `m1-${i}`, 1, 1, 'message', 'user', 0)
        if (cleared) {
          insertItem.run(sessionId, 'epoch-1', `cc-${i}`, 2, 2, 'context-clear', null, 1)
        }
      }
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

describe('readOrcaJournalDiscoveryRows keyset paging', () => {
  it('pages across multiple discovery pages and matches an unbounded single-page scan', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-page-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, ORCA_JOURNAL_DISCOVERY_PAGE_SIZE + 80)

    const defaultSnapshots: number[] = []
    const defaultPaged = readOrcaJournalDiscoveryRows({
      dbPath,
      onSnapshot: (ms) => defaultSnapshots.push(ms)
    })

    const smallSnapshots: number[] = []
    const smallPaged = readOrcaJournalDiscoveryRows({
      dbPath,
      pageSize: 37,
      onSnapshot: (ms) => smallSnapshots.push(ms)
    })

    const unbounded = readOrcaJournalDiscoveryRows({
      dbPath,
      pageSize: 10_000
    })

    expect(defaultPaged.issues).toEqual([])
    expect(defaultPaged.rows.length).toBeGreaterThan(ORCA_JOURNAL_DISCOVERY_PAGE_SIZE)
    expect(defaultSnapshots.length).toBeGreaterThan(1)
    expect(smallSnapshots.length).toBeGreaterThan(defaultSnapshots.length)
    expect(defaultPaged.rows).toEqual(unbounded.rows)
    expect(smallPaged.rows).toEqual(unbounded.rows)
  })

  it('cooperatively closes the SQLite reader without checkpointing the WAL when an in-flight discover is aborted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-abort-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, 2)

    const pause = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
    const resume = () => {
      Atomics.store(pause, 0, 0)
      Atomics.notify(pause, 0)
    }
    const paused = Promise.withResolvers<void>()
    const writer = new Database(dbPath)
    const workers: ReturnType<typeof spawnWorkerThread>[] = []
    let terminateCalls = 0
    const client = new OrcaJournalSqliteWorkerClient({
      workerFactory: (workerData) => {
        const worker = spawnWorkerThread(workerBundlePath, {
          name: 'orca-foreign-sqlite-reader',
          workerData: { ...workerData, pause }
        })
        worker.on('message', (message: { paused?: true }) => {
          if (message.paused) {
            paused.resolve()
          }
        })
        const terminate = worker.terminate.bind(worker)
        worker.terminate = () => {
          terminateCalls += 1
          return terminate()
        }
        workers.push(worker)
        return worker
      }
    })
    const exits = () =>
      Promise.all(
        workers.filter((worker) => worker.threadId !== -1).map((worker) => once(worker, 'exit'))
      )
    try {
      writer.pragma('journal_mode = WAL')
      writer.exec('CREATE TABLE writes(body); INSERT INTO writes VALUES(zeroblob(200000))')
      // Bun's exit checkpoint empties a WAL whose frames are all checkpointed.
      writer.pragma('wal_checkpoint(PASSIVE)')
      const walSize = statSync(`${dbPath}-wal`).size
      expect(walSize).toBeGreaterThan(200_000)

      expect(await client.holdsChats(dbPath)).toBe(true)
      const controller = new AbortController()
      Atomics.store(pause, 0, 1)
      const discovered = client.discover({ dbPath, issues: [], signal: controller.signal })
      await Promise.race([paused.promise, discovered])
      controller.abort(new Error('scan cancelled'))
      const exited = exits()
      resume()
      await expect(discovered).rejects.toThrow('scan cancelled')
      await exited

      expect(workers).toHaveLength(1)
      expect(statSync(`${dbPath}-wal`).size).toBe(walSize)
      expect(terminateCalls).toBe(0)
    } finally {
      resume()
      client.dispose()
      await exits()
      writer.close()
    }
  })
})

const QUIET_CUTOFF_MS = 1_775_001_000_000
const ACTIVE_AT_MS = QUIET_CUTOFF_MS + 5_000

function discoverViaDispatch(args: {
  dbPath: string
  reuseQuietBeforeMs?: number
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  isCancelled?: () => boolean
}) {
  const response = handleOrcaJournalSqliteRequest(
    {
      id: 1,
      kind: 'orcaJournalDiscover',
      dbPath: args.dbPath,
      ...(args.reuseQuietBeforeMs !== undefined
        ? { reuseQuietBeforeMs: args.reuseQuietBeforeMs }
        : {}),
      ...(args.folderWorkspacePathsById
        ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
        : {})
    },
    args.isCancelled
  )
  expect(response.ok).toBe(true)
  if (!response.ok || response.kind !== 'orcaJournalDiscover') {
    throw new Error('Expected orcaJournalDiscover response')
  }
  return response.value
}

function mutateJournalDb(dbPath: string, run: (db: Database) => void): void {
  const db = new Database(dbPath)
  try {
    run(db)
  } finally {
    db.close()
  }
}

describe('handleOrcaJournalSqliteRequest discovery cache', () => {
  it('reuses quiet rows on settled and incremental passes without re-scanning all pages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-cache-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, ORCA_JOURNAL_DISCOVERY_PAGE_SIZE * 5)

    const settledNow = Date.now() + 10_000
    vi.useFakeTimers({ toFake: ['Date'], now: settledNow })
    const perfSpy = vi.spyOn(performance, 'now')

    const initial = discoverViaDispatch({ dbPath })
    const baseline = readOrcaJournalDiscoveryRows({ dbPath, pageSize: 10_000 })
    expect(initial.issues).toEqual([])
    expect(initial.rows).toEqual(baseline.rows)

    perfSpy.mockClear()
    const warmSettled = discoverViaDispatch({ dbPath, reuseQuietBeforeMs: QUIET_CUTOFF_MS })
    const settledSnapshots = perfSpy.mock.calls.length / 2
    expect(warmSettled.rows).toEqual(baseline.rows)
    expect(settledSnapshots).toBe(process.platform === 'win32' ? 2 : 0)

    vi.useRealTimers()
    mutateJournalDb(dbPath, (db) => {
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
          owner_fence, hidden, root, kind, message_role, context_clear, payload_json
        ) VALUES ('session-0001', 'epoch-1', 'm2-1', 2, 1, 3, 0, 1, 0, 1, 'message', 'assistant', 0, '{}')`
      ).run()
      db.prepare(
        'UPDATE journal_chat_state SET last_sequence = 3, last_activity_at = ? WHERE session_id = ?'
      ).run(ACTIVE_AT_MS, 'session-0001')
    })

    perfSpy.mockClear()
    const incremental = discoverViaDispatch({ dbPath, reuseQuietBeforeMs: QUIET_CUTOFF_MS })
    const incrementalSnapshots = perfSpy.mock.calls.length / 2
    const expectedAfterResume = readOrcaJournalDiscoveryRows({ dbPath, pageSize: 10_000 })
    expect(incremental.rows).toEqual(expectedAfterResume.rows)
    // Forgotten range scan + single 1024-row state page + 1 dirty batch (not all 5 full pages).
    expect(incrementalSnapshots).toBe(3)
  })

  it('tracks inserts, resumes, clears, forgets, unforgets, deletes, map changes, and swaps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-mutations-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, 40)

    const assertMatchesFull = (folderWorkspacePathsById?: Readonly<Record<string, string>>) => {
      const cached = discoverViaDispatch({
        dbPath,
        reuseQuietBeforeMs: QUIET_CUTOFF_MS,
        folderWorkspacePathsById
      })
      const fresh = readOrcaJournalDiscoveryRows({
        dbPath,
        folderWorkspacePathsById,
        pageSize: 10_000
      })
      expect(cached.rows).toEqual(fresh.rows)
      return cached.rows
    }

    mutateJournalDb(dbPath, (db) => {
      db.prepare(
        `UPDATE agent_session_records
         SET record_json = json_set(record_json, '$.location.workspaceKind', 'folder', '$.location.workspaceId', 'folder-5')
         WHERE session_id = 'session-0005'`
      ).run()
    })
    const folderMapA = { 'folder-5': '/work/folder-a' }
    const folderMapB = { 'folder-5': '/work/folder-b' }
    discoverViaDispatch({ dbPath, folderWorkspacePathsById: folderMapA })

    mutateJournalDb(dbPath, (db) => {
      const base = agentSessionRecordFixture()
      const newRecord = {
        ...base,
        sessionId: 'session-0099',
        provider: 'devin',
        createdAt: 1_775_000_000_099,
        updatedAt: 1_775_000_100_099,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: '/repo/ws-99',
          workspaceKind: 'git-worktree'
        }
      }
      db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)').run(
        'session-0099',
        JSON.stringify(newRecord)
      )
      db.prepare(
        `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
         VALUES ('session-0099', '/repo/ws-99', 'epoch-1', 1, 1, 1775000200099)`
      ).run()
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
          owner_fence, hidden, root, kind, message_role, context_clear, payload_json
        ) VALUES ('session-0099', 'epoch-1', 'm1-99', 1, 1, 1, 0, 1, 0, 1, 'message', 'user', 0, '{}')`
      ).run()
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
          owner_fence, hidden, root, kind, message_role, context_clear, payload_json
        ) VALUES ('session-0001', 'epoch-1', 'm2-1', 2, 1, 3, 0, 1, 0, 1, 'message', 'assistant', 0, '{}')`
      ).run()
      db.prepare(
        'UPDATE journal_chat_state SET last_sequence = 3, last_activity_at = ? WHERE session_id = ?'
      ).run(ACTIVE_AT_MS, 'session-0001')
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
          owner_fence, hidden, root, kind, message_role, context_clear, payload_json
        ) VALUES ('session-0002', 'epoch-1', 'cc-2', 2, 1, 3, 0, 1, 0, 1, 'context-clear', NULL, 1, '{}')`
      ).run()
      db.prepare(
        "UPDATE journal_chat_state SET last_sequence = 3 WHERE session_id = 'session-0002'"
      ).run()
      db.prepare(
        "INSERT INTO agent_session_store_meta(key, value) VALUES ('journal.forgotten-chat:session-0003', '{}')"
      ).run()
      db.prepare(
        "DELETE FROM agent_session_store_meta WHERE key = 'journal.forgotten-chat:session-0019'"
      ).run()
      db.prepare("DELETE FROM journal_chat_state WHERE session_id = 'session-0004'").run()
      db.prepare("DELETE FROM agent_session_records WHERE session_id = 'session-0004'").run()
    })

    const afterMutations = assertMatchesFull(folderMapA)
    expect(afterMutations.some((row) => row.sessionId === 'session-0099')).toBe(true)
    expect(afterMutations.some((row) => row.sessionId === 'session-0002')).toBe(false)
    expect(afterMutations.some((row) => row.sessionId === 'session-0003')).toBe(false)
    expect(afterMutations.some((row) => row.sessionId === 'session-0019')).toBe(true)
    expect(afterMutations.some((row) => row.sessionId === 'session-0004')).toBe(false)
    expect(afterMutations.find((row) => row.sessionId === 'session-0005')?.cwd).toBe(
      '/work/folder-a'
    )

    const afterMapChange = assertMatchesFull(folderMapB)
    expect(afterMapChange.find((row) => row.sessionId === 'session-0005')?.cwd).toBe(
      '/work/folder-b'
    )

    // In-place record_json change on an active chat updates immediately; on a quiet chat it updates on full sweep.
    mutateJournalDb(dbPath, (db) => {
      db.prepare(
        `UPDATE agent_session_records
         SET record_json = json_set(record_json, '$.launchDirectory', '/work/active-launch')
         WHERE session_id = 'session-0001'`
      ).run()
      db.prepare(
        `UPDATE agent_session_records
         SET record_json = json_set(record_json, '$.launchDirectory', '/work/quiet-launch')
         WHERE session_id = 'session-0005'`
      ).run()
    })
    const afterActiveEdit = discoverViaDispatch({
      dbPath,
      reuseQuietBeforeMs: QUIET_CUTOFF_MS,
      folderWorkspacePathsById: folderMapB
    })
    expect(afterActiveEdit.rows.find((row) => row.sessionId === 'session-0001')?.cwd).toBe(
      '/work/active-launch'
    )
    expect(afterActiveEdit.rows.find((row) => row.sessionId === 'session-0005')?.cwd).toBe(
      '/work/folder-b'
    )
    const afterFullSweep = discoverViaDispatch({ dbPath, folderWorkspacePathsById: folderMapB })
    expect(afterFullSweep.rows.find((row) => row.sessionId === 'session-0005')?.cwd).toBe(
      '/work/quiet-launch'
    )

    const replacementPath = join(dir, 'replacement.db')
    seedMultiPageJournal(replacementPath, 6)
    renameSync(replacementPath, dbPath)
    const afterSwap = assertMatchesFull(folderMapB)
    expect(afterSwap).toHaveLength(5)
  })

  it('preserves cached discovery state when an incremental scan is cancelled mid-pass', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-cancel-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, 10)
    discoverViaDispatch({ dbPath })

    mutateJournalDb(dbPath, (db) => {
      db.prepare(
        "INSERT INTO agent_session_store_meta(key, value) VALUES ('journal.forgotten-chat:session-0001', '{}')"
      ).run()
    })

    let checks = 0
    const cancelled = discoverViaDispatch({
      dbPath,
      reuseQuietBeforeMs: QUIET_CUTOFF_MS,
      isCancelled: () => {
        checks += 1
        return checks >= 3
      }
    })
    expect(cancelled.rows).toEqual([])

    const recovered = discoverViaDispatch({ dbPath, reuseQuietBeforeMs: QUIET_CUTOFF_MS })
    const expected = readOrcaJournalDiscoveryRows({ dbPath, pageSize: 10_000 })
    expect(recovered.rows).toEqual(expected.rows)
    expect(recovered.rows.some((row) => row.sessionId === 'session-0001')).toBe(false)
  })
})
