import { once } from 'node:events'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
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
  }, 15_000)
})
