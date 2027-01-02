import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../../../../sqlite/sync-database'
import { openDevinSessionsFixture } from '../../devin/session-scanner-devin-sqlite.test-fixture'
import { listOpenCodeSqliteSessions } from '../sqlite/session-scanner-opencode-sqlite-list'
import {
  clearOpenCodeSqliteDiscoveryCache,
  listOpenCodeSqliteSessionsCached
} from './session-scanner-opencode-sqlite-discovery-cache'
import { handleOpenCodeSqliteRequest } from './session-scanner-opencode-sqlite-dispatch'
import type {
  OpenCodeSqliteListValue,
  SqliteReaderAgent
} from './session-scanner-opencode-sqlite-worker-protocol'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearOpenCodeSqliteDiscoveryCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function seedOpenCodeStore(
  dbPath: string,
  options: {
    v1?: readonly { id: string; timeUpdated: number; directory?: string }[]
    v2?: readonly { id: string; timeUpdated: number; directory?: string }[]
    wal?: boolean
  }
): void {
  const db = new SyncDatabase(dbPath)
  try {
    if (options.wal) {
      db.exec('PRAGMA journal_mode = WAL')
    }
    if (options.v1) {
      db.exec(
        `CREATE TABLE session (
          id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER
        )`
      )
      const insertV1 = db.prepare(
        `INSERT INTO session (id, parent_id, directory, time_created, time_updated, time_archived)
         VALUES (?, NULL, ?, ?, ?, NULL)`
      )
      for (const row of options.v1) {
        insertV1.run(row.id, row.directory ?? '/repo/a', row.timeUpdated, row.timeUpdated)
      }
    }
    if (options.v2) {
      db.exec(
        `CREATE TABLE session_v2 (
          id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER
        )`
      )
      const insertV2 = db.prepare(
        `INSERT INTO session_v2 (id, parent_id, directory, time_created, time_updated, time_archived)
         VALUES (?, NULL, ?, ?, ?, NULL)`
      )
      for (const row of options.v2) {
        insertV2.run(row.id, row.directory ?? '/repo/a', row.timeUpdated, row.timeUpdated)
      }
    }
  } finally {
    db.close()
  }
}

function seedHermesStore(dbPath: string): void {
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, parent_session_id TEXT, started_at REAL NOT NULL,
        last_activity_at REAL, cwd TEXT
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, timestamp REAL NOT NULL
      );
      INSERT INTO sessions (id, parent_session_id, started_at, last_activity_at, cwd)
      VALUES ('hermes-1', NULL, 1767225600, 1767225660, '/repo/hermes');
      INSERT INTO messages (session_id, role, content, timestamp)
      VALUES ('hermes-1', 'user', 'hello', 1767225660);
    `)
  } finally {
    db.close()
  }
}

function seedDevinStore(dbPath: string): void {
  const db = openDevinSessionsFixture(dbPath)
  try {
    db.exec(`
      INSERT INTO sessions
        (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, main_chain_id, hidden)
      VALUES
        ('devin-1', '/repo/devin', 'cloud', 'devin-model', 'smart', 1767225600, 1767225660, 'Devin chat', 1, 0);
      INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
      VALUES ('devin-1', 1, NULL, '{"role":"user","content":"hi","metadata":{"is_user_input":true}}', 1767225620);
    `)
  } finally {
    db.close()
  }
}

async function listViaDispatch(args: {
  dbPaths: readonly string[]
  limit?: number | null
  agent?: SqliteReaderAgent
  scopePaths?: readonly string[]
}): Promise<OpenCodeSqliteListValue> {
  const response = await handleOpenCodeSqliteRequest({
    id: 1,
    kind: 'list',
    dbPaths: args.dbPaths,
    limit: args.limit ?? null,
    ...(args.agent ? { agent: args.agent } : {}),
    ...(args.scopePaths ? { scopePaths: args.scopePaths } : {})
  })
  expect(response.ok).toBe(true)
  if (!response.ok) {
    throw new Error(response.error)
  }
  const { value } = response
  if (
    typeof value !== 'object' ||
    value === null ||
    !('candidates' in value) ||
    !Array.isArray(value.candidates) ||
    !('issues' in value) ||
    !Array.isArray(value.issues)
  ) {
    throw new Error('Expected OpenCode SQLite list response')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified above to match OpenCodeSqliteListValue.
  return value as OpenCodeSqliteListValue
}

async function storedIdsViaDispatch(
  dbPath: string,
  sessionIds: readonly string[]
): Promise<string[]> {
  const response = await handleOpenCodeSqliteRequest({
    id: 2,
    kind: 'stored-session-ids',
    dbPath,
    sessionIds
  })
  expect(response.ok).toBe(true)
  if (!response.ok) {
    throw new Error(response.error)
  }
  if (
    !Array.isArray(response.value) ||
    !response.value.every((item): item is string => typeof item === 'string')
  ) {
    throw new Error('Expected stored-session-ids string[] response')
  }
  return response.value
}

describe('handleOpenCodeSqliteRequest discovery cache', () => {
  it('reuses settled cache hits across all SQLite agents and stored-session-ids without reopening SQLite', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-cache-')
    const openCodeDb = join(dir, 'opencode.db')
    const zcodeDb = join(dir, 'db.sqlite')
    const hermesDb = join(dir, 'state.db')
    const devinDb = join(dir, 'sessions.db')

    seedOpenCodeStore(openCodeDb, {
      v1: [{ id: 'v1-only', timeUpdated: 1_000 }],
      v2: [{ id: 'v2-only', timeUpdated: 2_000 }]
    })
    seedOpenCodeStore(zcodeDb, { v1: [{ id: 'zc-1', timeUpdated: 3_000 }] })
    seedHermesStore(hermesDb)
    seedDevinStore(devinDb)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    const prepareSpy = vi.spyOn(SyncDatabase.prototype, 'prepare')

    const v1First = await listViaDispatch({ dbPaths: [openCodeDb], limit: 200 })
    const v2First = await listViaDispatch({ dbPaths: [openCodeDb], limit: 200, agent: 'opencode2' })
    const zcodeFirst = await listViaDispatch({ dbPaths: [zcodeDb], limit: 200, agent: 'zcode' })
    const hermesFirst = await listViaDispatch({ dbPaths: [hermesDb], limit: 200, agent: 'hermes' })
    const devinFirst = await listViaDispatch({ dbPaths: [devinDb], limit: 200, agent: 'devin' })
    const storedFirst = await storedIdsViaDispatch(openCodeDb, ['v1-only', 'v2-only', 'missing'])

    expect(v1First.candidates.map((c) => c.file.path)).toEqual([`${openCodeDb}#v1-only`])
    expect(v2First.candidates.map((c) => c.file.path)).toEqual([`${openCodeDb}#v2-only`])
    expect(zcodeFirst.candidates.map((c) => c.file.path)).toEqual([`${zcodeDb}#zc-1`])
    expect(hermesFirst.candidates.map((c) => c.file.path)).toEqual([`${hermesDb}#hermes-1`])
    expect(devinFirst.candidates.map((c) => c.file.path)).toEqual([`${devinDb}#devin-1`])
    expect(storedFirst).toEqual(['v1-only', 'v2-only'])
    expect(prepareSpy).toHaveBeenCalled()

    // Caller mutation must not leak into cached entries.
    v1First.candidates[0].file.mtimeMs = 0
    v1First.candidates.push({
      agent: 'opencode',
      file: { path: `${openCodeDb}#mutated`, mtimeMs: 99, modifiedAt: new Date(99).toISOString() },
      codexHome: null
    })
    storedFirst.push('mutated')

    prepareSpy.mockClear()
    const v1Second = await listViaDispatch({ dbPaths: [openCodeDb], limit: 200 })
    const v2Second = await listViaDispatch({
      dbPaths: [openCodeDb],
      limit: 200,
      agent: 'opencode2'
    })
    const zcodeSecond = await listViaDispatch({ dbPaths: [zcodeDb], limit: 200, agent: 'zcode' })
    const hermesSecond = await listViaDispatch({ dbPaths: [hermesDb], limit: 200, agent: 'hermes' })
    const devinSecond = await listViaDispatch({ dbPaths: [devinDb], limit: 200, agent: 'devin' })
    const storedSecond = await storedIdsViaDispatch(openCodeDb, ['v1-only', 'v2-only', 'missing'])

    expect(v1Second.candidates.map((c) => [c.file.path, c.file.mtimeMs])).toEqual([
      [`${openCodeDb}#v1-only`, 1_000]
    ])
    expect(v2Second.candidates.map((c) => c.file.path)).toEqual([`${openCodeDb}#v2-only`])
    expect(zcodeSecond.candidates.map((c) => c.file.path)).toEqual([`${zcodeDb}#zc-1`])
    expect(hermesSecond.candidates.map((c) => c.file.path)).toEqual([`${hermesDb}#hermes-1`])
    expect(devinSecond.candidates.map((c) => c.file.path)).toEqual([`${devinDb}#devin-1`])
    expect(storedSecond).toEqual(['v1-only', 'v2-only'])
    if (process.platform === 'win32') {
      expect(prepareSpy).toHaveBeenCalled()
    } else {
      expect(prepareSpy).not.toHaveBeenCalled()
    }
  })

  it('bypasses unsettled databases and invalidates on write, WAL append, checkpoint, rename, and delete', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-invalidate-')
    const dbPath = join(dir, 'opencode.db')
    seedOpenCodeStore(dbPath, {
      v1: [{ id: 'v1-a', timeUpdated: 1_000 }],
      v2: [{ id: 'v2-a', timeUpdated: 1_000 }],
      wal: true
    })

    // Freshly written DB (< 3s) must bypass the cache so immediate writes are visible.
    const unsettledFirst = await listViaDispatch({ dbPaths: [dbPath] })
    expect(unsettledFirst.candidates.map((c) => c.file.path)).toEqual([`${dbPath}#v1-a`])

    const directWriter = new SyncDatabase(dbPath)
    try {
      directWriter.exec("INSERT INTO session VALUES ('v1-b', NULL, '/repo/a', 2000, 2000, NULL)")
    } finally {
      directWriter.close()
    }
    const unsettledSecond = await listViaDispatch({ dbPaths: [dbPath] })
    expect(unsettledSecond.candidates.map((c) => c.file.path)).toEqual([
      `${dbPath}#v1-b`,
      `${dbPath}#v1-a`
    ])

    // Settle and warm cache, then append via WAL while keeping the main file unchanged.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    const prepareSpy = vi.spyOn(SyncDatabase.prototype, 'prepare')
    await listViaDispatch({ dbPaths: [dbPath] })
    await listViaDispatch({ dbPaths: [dbPath], agent: 'opencode2' })
    await storedIdsViaDispatch(dbPath, ['v1-a', 'v1-wal', 'v2-wal'])
    prepareSpy.mockClear()
    await listViaDispatch({ dbPaths: [dbPath] })
    await listViaDispatch({ dbPaths: [dbPath], agent: 'opencode2' })
    await storedIdsViaDispatch(dbPath, ['v1-a', 'v1-wal', 'v2-wal'])
    if (process.platform !== 'win32') {
      expect(prepareSpy).not.toHaveBeenCalled()
    }

    vi.useRealTimers()
    const walWriter = new SyncDatabase(dbPath)
    try {
      walWriter.exec(`
        PRAGMA wal_autocheckpoint = 0;
        INSERT INTO session VALUES ('v1-wal', NULL, '/repo/a', 3000, 3000, NULL);
        INSERT INTO session_v2 VALUES ('v2-wal', NULL, '/repo/a', 3000, 3000, NULL);
      `)
      const afterWalV1 = await listViaDispatch({ dbPaths: [dbPath] })
      const afterWalV2 = await listViaDispatch({ dbPaths: [dbPath], agent: 'opencode2' })
      const afterWalIds = await storedIdsViaDispatch(dbPath, ['v1-a', 'v1-wal', 'v2-wal'])
      expect(afterWalV1.candidates.map((c) => c.file.path)).toEqual([
        `${dbPath}#v1-wal`,
        `${dbPath}#v1-b`,
        `${dbPath}#v1-a`
      ])
      expect(afterWalV2.candidates.map((c) => c.file.path)).toEqual([
        `${dbPath}#v2-wal`,
        `${dbPath}#v2-a`
      ])
      expect(afterWalIds).toEqual(['v1-a', 'v1-wal', 'v2-wal'])

      walWriter.pragma('wal_checkpoint(TRUNCATE)')
    } finally {
      walWriter.close()
    }

    const afterCheckpoint = await listViaDispatch({ dbPaths: [dbPath] })
    expect(afterCheckpoint.candidates.map((c) => c.file.path)).toEqual([
      `${dbPath}#v1-wal`,
      `${dbPath}#v1-b`,
      `${dbPath}#v1-a`
    ])

    // File swap (renameSync) and deletion must invalidate cached entries immediately.
    const replacementPath = join(dir, 'replacement.db')
    seedOpenCodeStore(replacementPath, { v1: [{ id: 'v1-replaced', timeUpdated: 9_000 }] })
    renameSync(replacementPath, dbPath)
    const afterSwap = await listViaDispatch({ dbPaths: [dbPath] })
    expect(afterSwap.candidates.map((c) => c.file.path)).toEqual([`${dbPath}#v1-replaced`])

    rmSync(dbPath)
    const afterDelete = await listViaDispatch({ dbPaths: [dbPath] })
    expect(afterDelete.candidates).toEqual([])
    expect(afterDelete.issues).toHaveLength(1)
  })

  it('keeps quiet sibling databases cached during multi-DB scans while preserving dedupe and sort order', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-multidb-')
    const dbA = join(dir, 'opencode.db')
    const dbB = join(dir, 'opencode-beta.db')

    seedOpenCodeStore(dbA, {
      v1: [
        { id: 'shared', timeUpdated: 1_000 },
        { id: 'a-only', timeUpdated: 500 }
      ],
      wal: true
    })
    seedOpenCodeStore(dbB, {
      v1: [
        { id: 'shared', timeUpdated: 2_000 },
        { id: 'b-only', timeUpdated: 1_500 }
      ],
      wal: true
    })

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    const openedPaths: string[] = []
    const readMulti = () =>
      listOpenCodeSqliteSessionsCached({
        agent: 'opencode',
        dbPaths: [dbA, dbB],
        limit: 100,
        readDb: (dbPath, issues) => {
          openedPaths.push(dbPath)
          return listOpenCodeSqliteSessions({ dbPaths: [dbPath], limit: 100, issues })
        }
      })

    const first = await readMulti()
    expect(first.issues).toEqual([])
    expect(first.candidates.map((c) => c.file.path)).toEqual([
      `${dbB}#shared`,
      `${dbB}#b-only`,
      `${dbA}#a-only`
    ])
    expect(openedPaths).toEqual([dbA, dbB])

    openedPaths.length = 0
    const second = await readMulti()
    expect(second.candidates.map((c) => c.file.path)).toEqual([
      `${dbB}#shared`,
      `${dbB}#b-only`,
      `${dbA}#a-only`
    ])
    expect(openedPaths).toEqual(process.platform === 'win32' ? [dbA, dbB] : [])

    vi.useRealTimers()
    const writer = new SyncDatabase(dbB)
    try {
      // Keep the write in -wal so dbB's stamp changes even within coarse filesystem timer ticks.
      writer.exec(`
        PRAGMA wal_autocheckpoint = 0;
        INSERT INTO session VALUES ('b-new', NULL, '/repo/a', 3000, 3000, NULL);
      `)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
      openedPaths.length = 0
      const third = await readMulti()
      expect(third.candidates.map((c) => c.file.path)).toEqual([
        `${dbB}#b-new`,
        `${dbB}#shared`,
        `${dbB}#b-only`,
        `${dbA}#a-only`
      ])
      expect(openedPaths).toEqual(process.platform === 'win32' ? [dbA, dbB] : [dbB])
    } finally {
      writer.close()
    }
  })

  it('isolates cache keys by limit, scopePaths, and sessionIds, and does not cache corrupt reads', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-keys-')
    const dbPath = join(dir, 'opencode.db')
    seedOpenCodeStore(dbPath, {
      v1: [
        { id: 'v1-1', timeUpdated: 3_000, directory: '/repo/a' },
        { id: 'v1-2', timeUpdated: 2_000, directory: '/repo/b' },
        { id: 'v1-3', timeUpdated: 1_000, directory: '/repo/a' }
      ]
    })

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    const prepareSpy = vi.spyOn(SyncDatabase.prototype, 'prepare')

    const limited = await listViaDispatch({ dbPaths: [dbPath], limit: 1 })
    const unlimited = await listViaDispatch({ dbPaths: [dbPath], limit: null })
    const scopeA = await listViaDispatch({ dbPaths: [dbPath], scopePaths: ['/repo/a'] })
    const scopeB = await listViaDispatch({ dbPaths: [dbPath], scopePaths: ['/repo/b'] })
    const scopeBoth = await listViaDispatch({
      dbPaths: [dbPath],
      scopePaths: ['/repo/b', '/repo/a']
    })
    const idsOne = await storedIdsViaDispatch(dbPath, ['v1-1'])
    const idsTwo = await storedIdsViaDispatch(dbPath, ['v1-2'])

    expect(limited.candidates.map((c) => c.file.path)).toEqual([`${dbPath}#v1-1`])
    expect(unlimited.candidates.map((c) => c.file.path)).toEqual([
      `${dbPath}#v1-1`,
      `${dbPath}#v1-2`,
      `${dbPath}#v1-3`
    ])
    expect(scopeA.candidates.map((c) => c.file.path)).toEqual([`${dbPath}#v1-1`, `${dbPath}#v1-3`])
    expect(scopeB.candidates.map((c) => c.file.path)).toEqual([`${dbPath}#v1-2`])
    expect(scopeBoth.candidates).toHaveLength(3)
    expect(idsOne).toEqual(['v1-1'])
    expect(idsTwo).toEqual(['v1-2'])

    prepareSpy.mockClear()
    const scopeBothReordered = await listViaDispatch({
      dbPaths: [dbPath],
      scopePaths: ['/repo/a', '/repo/b', '/repo/a']
    })
    expect(scopeBothReordered.candidates).toHaveLength(3)
    if (process.platform !== 'win32') {
      expect(prepareSpy).not.toHaveBeenCalled()
    }

    // Corrupt DB must report structured scope issues for opencode2 and recover once repaired.
    vi.useRealTimers()
    const corruptPath = join(dir, 'opencode-corrupt.db')
    writeFileSync(corruptPath, 'not a sqlite database')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })

    const firstCorrupt = await listViaDispatch({ dbPaths: [corruptPath], agent: 'opencode2' })
    expect(firstCorrupt.candidates).toEqual([])
    expect(firstCorrupt.issues).toMatchObject([
      {
        agent: 'opencode2',
        kind: 'scope',
        path: corruptPath,
        messageCode: 'openCodeDatabaseUnreadable'
      }
    ])

    let issueReads = 0
    const readWithIssue = () =>
      listOpenCodeSqliteSessionsCached({
        agent: 'opencode2',
        dbPaths: [corruptPath],
        limit: 100,
        readDb: async (path, issues) => {
          issueReads += 1
          issues.push({ agent: 'opencode2', kind: 'scope', path, message: 'unreadable' })
          return []
        }
      })
    await readWithIssue()
    await readWithIssue()
    expect(issueReads).toBe(2)

    vi.useRealTimers()
    rmSync(corruptPath)
    seedOpenCodeStore(corruptPath, { v2: [{ id: 'recovered', timeUpdated: 5_000 }] })
    const recovered = await listViaDispatch({ dbPaths: [corruptPath], agent: 'opencode2' })
    expect(recovered.issues).toEqual([])
    expect(recovered.candidates.map((c) => c.file.path)).toEqual([`${corruptPath}#recovered`])
  })
})
