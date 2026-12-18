import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { isolatedScanRoots } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import * as transcriptFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import SyncDatabase from '../../sqlite/sync-database'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { runSessionSearchPass } from './session-search-pass'

vi.mock(
  '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

const DEVIN_SCHEMA = `CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT, model TEXT,
  created_at INTEGER, last_activity_at INTEGER, title TEXT, main_chain_id INTEGER,
  hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT, node_id INTEGER,
  parent_node_id INTEGER, chat_message TEXT, created_at INTEGER, UNIQUE(session_id, node_id));`

test('distinguishes a Devin database access failure from a healthy empty database', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-devin-health-'))
  const dbPath = join(root, 'sessions.db')
  const db = new SyncDatabase(dbPath)
  const store = new SessionSearchStore(join(root, 'search.sqlite'))
  const roots = isolatedScanRoots(root)
  const scan = () =>
    runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings()
    })
  const access = transcriptFs.wslGatedAccess
  const accessSpy = vi.spyOn(transcriptFs, 'wslGatedAccess')

  try {
    db.exec(DEVIN_SCHEMA)
    const empty = await scan()
    expect(empty.rootsWithFiles.has(root)).toBe(false)
    expect(empty.degradedRoots).toEqual([])

    accessSpy.mockImplementation((path, priority, signal) =>
      path === dbPath
        ? Promise.reject(Object.assign(new Error('Access denied'), { code: 'EACCES' }))
        : access(path, priority, signal)
    )
    const inaccessible = await scan()
    expect(inaccessible.rootsWithFiles.has(root)).toBe(false)
    expect(inaccessible.degradedRoots).toEqual([{ root, reason: 'Access denied' }])
  } finally {
    accessSpy.mockRestore()
    store.close()
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('retires a hidden Devin session only on a full listing and a deleted database on recent passes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-devin-retirement-'))
  const dbPath = join(root, 'sessions.db')
  const db = new SyncDatabase(dbPath)
  let dbOpen = true
  const store = new SessionSearchStore(join(root, 'search.sqlite'))
  const engine = new SessionSearchEngine(store.connection)
  const unregister = registerSessionSearchIndexConsumer(store)
  const roots = isolatedScanRoots(root)
  let previousRootsWithFiles: Set<string> | undefined
  async function scan(full: boolean) {
    const result = await runSessionSearchPass({
      store,
      roots,
      full,
      recentPerAgent: 1,
      previousRootsWithFiles,
      listings: new SessionSearchDirectoryListings()
    })
    previousRootsWithFiles = result.rootsWithFiles
    return result
  }
  const hits = () => engine.search({ query: 'archiveneedle' }).hits.map(({ agent }) => agent)

  try {
    db.exec(`PRAGMA journal_mode=WAL;
      ${DEVIN_SCHEMA}
      INSERT INTO sessions VALUES
        ('devin-fixture', '/fixture', 'model', 1767225600, 1767225601, 'Devin', 1, 0);
      INSERT INTO message_nodes VALUES (1, 'devin-fixture', 1, NULL,
        '{"role":"user","content":"archiveneedle","metadata":{"is_user_input":true}}', 1767225601);`)
    await scan(true)
    expect(hits()).toEqual(['devin'])

    db.exec('ALTER TABLE message_nodes RENAME TO unknown_schema')
    await scan(true)
    expect(hits()).toEqual(['devin'])

    db.exec('ALTER TABLE unknown_schema RENAME TO message_nodes; UPDATE sessions SET hidden = 1')
    // Without an enumeration a recent pass keeps rows of a present database, leaving the root healthy.
    expect((await scan(false)).degradedRoots).toEqual([])
    expect(hits()).toEqual(['devin'])

    await scan(true)
    expect(hits()).toEqual([])

    db.exec('UPDATE sessions SET hidden = 0')
    await scan(true)
    expect(hits()).toEqual(['devin'])
    db.close()
    dbOpen = false
    await rm(dbPath)
    // A newly emptied root keeps its rows for one pass of grace; the next recent pass retires them.
    await scan(false)
    await scan(false)
    expect(hits()).toEqual([])
  } finally {
    unregister()
    store.close()
    if (dbOpen) {
      db.close()
    }
    await rm(root, { recursive: true, force: true })
  }
})
