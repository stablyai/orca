import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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

function seedMultiPageJournal(dbPath: string, totalChats: number, recordPaddingChars = 0): void {
  const padding = recordPaddingChars > 0 ? 'x'.repeat(recordPaddingChars) : ''
  const db = new Database(dbPath)
  try {
    db.pragma('synchronous = OFF')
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
        },
        ...(padding ? { padding } : {})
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
    seedMultiPageJournal(dbPath, 2_500, 8_192)

    const writer = new Database(dbPath)
    const workers: ReturnType<typeof spawnWorkerThread>[] = []
    let terminateCalls = 0
    const client = new OrcaJournalSqliteWorkerClient({
      workerFactory: (workerData?: { cancelBuffer?: SharedArrayBuffer }) => {
        const worker = spawnWorkerThread(workerBundlePath, {
          name: 'orca-foreign-sqlite-reader',
          ...(workerData ? { workerData } : {})
        })
        const origTerminate = worker.terminate.bind(worker)
        worker.terminate = () => {
          terminateCalls += 1
          return origTerminate()
        }
        workers.push(worker)
        return worker
      }
    })
    try {
      writer.pragma('journal_mode = WAL')
      expect(await client.holdsChats(dbPath)).toBe(true)

      writer.exec('CREATE TABLE writes(body); INSERT INTO writes VALUES(zeroblob(200000))')
      writer.pragma('wal_checkpoint(PASSIVE)')
      expect(statSync(`${dbPath}-wal`).size).toBeGreaterThan(200_000)

      const controller = new AbortController()
      let discoverFinished = false
      const pending = client
        .discover({ dbPath, issues: [], signal: controller.signal })
        .finally(() => {
          discoverFinished = true
        })
        .then(
          () => null,
          (error: unknown) => error
        )

      let sawBusyReader = false
      const deadline = Date.now() + 3_000
      while (!discoverFinished && Date.now() < deadline) {
        writer.exec('INSERT INTO writes VALUES(zeroblob(4096))')
        const result = writer.pragma('wal_checkpoint(PASSIVE)')
        const row = Array.isArray(result) ? result[0] : undefined
        if (
          row &&
          typeof row === 'object' &&
          'log' in row &&
          'checkpointed' in row &&
          Number(row.checkpointed) < Number(row.log)
        ) {
          sawBusyReader = true
          break
        }
        await new Promise((resolveTick) => setImmediate(resolveTick))
      }

      expect(discoverFinished).toBe(false)
      expect(sawBusyReader).toBe(true)
      // Once the worker is confirmed inside discover, wait for a page boundary to checkpoint all
      // frames so Bun's exit TRUNCATE checkpoint empties the WAL on unpatched workers.
      let checkpointedAll = false
      while (!discoverFinished && Date.now() < deadline) {
        const result = writer.pragma('wal_checkpoint(PASSIVE)')
        const row = Array.isArray(result) ? result[0] : undefined
        if (
          row &&
          typeof row === 'object' &&
          'log' in row &&
          'checkpointed' in row &&
          Number(row.checkpointed) === Number(row.log)
        ) {
          checkpointedAll = true
          break
        }
        await new Promise((resolveTick) => setImmediate(resolveTick))
      }
      expect(discoverFinished).toBe(false)
      expect(checkpointedAll).toBe(true)
      const sizeBeforeAbort = statSync(`${dbPath}-wal`).size
      expect(sizeBeforeAbort).toBeGreaterThan(200_000)

      controller.abort(new Error('scan cancelled'))
      const error = await pending
      expect(error).toBeInstanceOf(Error)
      expect(error instanceof Error ? error.message : null).toBe('scan cancelled')
      expect(workers).toHaveLength(1)
      // LazyWorkerThreadHost strips worker listeners on destroy; threadId drops to -1 on exit.
      await vi.waitFor(
        () => {
          expect(workers[0]?.threadId).toBe(-1)
        },
        { timeout: 5_000 }
      )

      expect(statSync(`${dbPath}-wal`).size).toBe(sizeBeforeAbort)
      expect(terminateCalls).toBe(0)
    } finally {
      client.dispose()
      try {
        for (const worker of workers) {
          if (worker.threadId !== -1) {
            await vi.waitFor(
              () => {
                expect(worker.threadId).toBe(-1)
              },
              { timeout: 5_000 }
            )
          }
        }
      } finally {
        writer.close()
      }
    }
  }, 15_000)
})
