import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import {
  type OpenCodeUsageFixtureSpec,
  writeOpenCodeUsageDatabase
} from './opencode-usage-sqlite-fixture'
import { getDefaultState, normalizePersistedState } from './persisted-state-normalization'
import { scanOpenCodeUsageDatabases } from './scanner'

type ScanResult = Awaited<ReturnType<typeof scanOpenCodeUsageDatabases>>

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-opencode-usage-scan-')))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function writeStore(dataDir: string, sessionId: string, directory: string, tokens: number): void {
  writeOpenCodeUsageDatabase(join(dataDir, 'opencode.db'), {
    generation: 'v2-only',
    v2Sessions: [{ id: sessionId, directory, tokensInput: tokens }]
  })
}

describe('scanOpenCodeUsageDatabases', () => {
  it.each([
    {
      store: 'session_message',
      spec: (directory: string): OpenCodeUsageFixtureSpec => ({
        generation: 'v2-only',
        v2WithoutTokenColumns: true,
        v2Sessions: [{ id: 'ses_usage', directory }],
        assistantMessages: [
          { sessionId: 'ses_usage', rawData: JSON.stringify({ tokens: { input: 25, output: 5 } }) },
          { sessionId: 'ses_usage', rawData: '{not json' }
        ]
      })
    },
    {
      store: 'legacy message',
      spec: (directory: string): OpenCodeUsageFixtureSpec => ({
        generation: 'v1',
        legacySessions: [{ id: 'ses_usage', directory }],
        assistantMessages: [
          {
            sessionId: 'ses_usage',
            rawData: JSON.stringify({ role: 'assistant', tokens: { input: 25, output: 5 } })
          },
          { sessionId: 'ses_usage', rawData: '{not json' }
        ]
      })
    }
  ])('keeps scanning $store usage when a row holds malformed JSON', async ({ spec }) => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    writeOpenCodeUsageDatabase(join(root, 'data', 'opencode', 'opencode.db'), spec(worktreePath))

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(result.sessions.map((session) => [session.sessionId, session.totalInputTokens])).toEqual(
      [['ses_usage', 25]]
    )
  })

  it('counts a session on the days and models its messages used, whatever touched it last', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const noon = (day: number) => new Date(2026, 2, day, 12).getTime()
    const message = (day: number, model: string, cost: number, input: number) => ({
      sessionId: 'ses_long',
      timeCreated: noon(day),
      rawData: JSON.stringify({
        model: { id: model, providerID: 'anthropic' },
        cost,
        tokens: { input }
      })
    })
    const session = { id: 'ses_long', directory: worktreePath, timeCreated: noon(2) }
    writeOpenCodeUsageDatabase(join(root, 'data', 'opencode', 'opencode.db'), {
      generation: 'migrated',
      legacySessions: [{ ...session, cost: 6.5, tokensInput: 600 }],
      v2Sessions: [{ ...session, cost: 14.75, tokensInput: 1010, timeUpdated: noon(9) }],
      assistantMessages: [
        message(2, 'claude-sonnet-4-5', 6.5, 600),
        message(3, 'claude-sonnet-4-5', 8, 400),
        message(5, 'claude-haiku-4-5', 0.25, 10)
      ]
    })

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(
      result.dailyAggregates.map((row) => [
        row.day,
        row.model,
        row.estimatedCostUsd,
        row.inputTokens
      ])
    ).toEqual([
      ['2026-03-02', 'anthropic/claude-sonnet-4-5', 6.5, 600],
      ['2026-03-03', 'anthropic/claude-sonnet-4-5', 8, 400],
      ['2026-03-05', 'anthropic/claude-haiku-4-5', 0.25, 10]
    ])
    expect(
      result.sessions.map((row) => [row.sessionId, row.estimatedCostUsd, row.totalInputTokens])
    ).toEqual([['ses_long', 14.75, 1010]])
  })

  it('counts messages of a session_message table without a type column', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const dbPath = join(root, 'data', 'opencode', 'opencode.db')
    writeOpenCodeUsageDatabase(dbPath, {
      generation: 'v2-only',
      v2Sessions: [{ id: 'ses_untyped', directory: worktreePath, cost: 3, tokensInput: 30 }],
      assistantMessages: [
        { sessionId: 'ses_untyped', rawData: '{"cost":1,"tokens":{"input":10}}' },
        { sessionId: 'ses_untyped', rawData: '{"cost":2,"tokens":{"input":20}}' },
        { sessionId: 'ses_untyped', rawData: '{"text":"a prompt"}' }
      ]
    })
    const db = new SyncDatabase(dbPath)
    db.exec('ALTER TABLE session_message DROP COLUMN type')
    db.close()

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(
      result.sessions.map((row) => [row.eventCount, row.estimatedCostUsd, row.totalInputTokens])
    ).toEqual([[2, 3, 30]])
  })

  it('keeps usage that no message explains, and counts messages copied into a fork once', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const noon = (day: number) => new Date(2026, 2, day, 12).getTime()
    const session = { directory: worktreePath, timeUpdated: noon(9) }
    const message = (sessionId: string, day: number, cost: number, model?: string) => ({
      sessionId,
      timeCreated: noon(day),
      rawData: JSON.stringify({ role: 'assistant', modelID: model, cost, tokens: { input: 10 } })
    })
    writeOpenCodeUsageDatabase(join(root, 'data', 'opencode', 'opencode.db'), {
      generation: 'v1',
      legacySessions: [
        { ...session, id: 'no_messages', timeCreated: noon(1), cost: 4, tokensInput: 40 },
        { ...session, id: 'cost_left', timeCreated: noon(2), cost: 2, tokensInput: 10 },
        { ...session, id: 'parent', timeCreated: noon(4), cost: 0.8, tokensInput: 20 },
        { ...session, id: 'fork', timeCreated: noon(6), cost: 1.3, tokensInput: 30 },
        { ...session, id: 'cost_only', timeCreated: noon(8), cost: 3 }
      ],
      assistantMessages: [
        message('cost_left', 3, 1),
        message('parent', 4, 0.1, 'haiku'),
        message('parent', 5, 0.7, 'haiku'),
        message('fork', 4, 0.1, 'haiku'),
        message('fork', 5, 0.7, 'haiku'),
        message('fork', 7, 0.5, 'haiku')
      ]
    })

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(
      result.dailyAggregates.map((row) => [
        row.day,
        row.model,
        row.eventCount,
        row.estimatedCostUsd,
        row.inputTokens
      ])
    ).toEqual([
      ['2026-03-01', 'anthropic/claude-sonnet-4-5', 1, 4, 40],
      ['2026-03-02', 'anthropic/claude-sonnet-4-5', 1, 1, 0],
      ['2026-03-03', 'anthropic/claude-sonnet-4-5', 1, 1, 10],
      ['2026-03-04', 'haiku', 1, 0.1, 10],
      ['2026-03-05', 'haiku', 1, 0.7, 10],
      ['2026-03-07', 'haiku', 1, 0.5, 10],
      ['2026-03-08', 'anthropic/claude-sonnet-4-5', 1, 3, 0]
    ])
  })

  it('counts fork history once without session totals, even after the parent is deleted', async () => {
    const dbPath = join(root, 'opencode.db')
    vi.stubEnv('OPENCODE_DB', dbPath)
    const db = new SyncDatabase(dbPath)
    try {
      db.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, time_created INTEGER);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER,
                              time_updated INTEGER, data TEXT);
        INSERT INTO session VALUES ('parent', 1740000000000), ('fork', 1740000002000);
        INSERT INTO message VALUES
          ('original', 'parent', 1740000001000, 1740000001000,
           '{"role":"assistant","parentID":"p","cost":1,"tokens":{"input":10,"output":2}}'),
          ('copy', 'fork', 1740000001000, 1740000001000,
           '{"role":"assistant","parentID":"f","cost":1,"tokens":{"input":10,"output":2}}'),
          ('new', 'fork', 1740000003000, 1740000003000,
           '{"role":"assistant","cost":2,"tokens":{"input":20,"output":3}}');
      `)

      const first = await scanOpenCodeUsageDatabases([], [])
      expect.soft(first.sessions).toMatchObject([
        { sessionId: 'fork', eventCount: 1, totalTokens: 23, estimatedCostUsd: 2 },
        { sessionId: 'parent', eventCount: 1, totalTokens: 12, estimatedCostUsd: 1 }
      ])

      const cache = normalizePersistedState({
        ...getDefaultState(),
        schemaVersion: 9,
        processedDatabases: first.processedDatabases.map((database) => ({
          ...database,
          dailyAggregates: database.dailyAggregates.map((day) => ({
            ...day,
            eventCount: 3,
            totalTokens: 47,
            estimatedCostUsd: 4
          }))
        }))
      })
      const rescanned = await scanOpenCodeUsageDatabases([], cache.processedDatabases)
      expect(rescanned.dailyAggregates).toMatchObject([
        { eventCount: 2, totalTokens: 35, estimatedCostUsd: 3 }
      ])

      db.exec("DELETE FROM session WHERE id = 'parent'")
      const orphaned = await scanOpenCodeUsageDatabases([], [])
      expect(orphaned.sessions).toMatchObject([
        { sessionId: 'fork', eventCount: 2, totalTokens: 35, estimatedCostUsd: 3 }
      ])
    } finally {
      db.close()
    }
  })

  it('rereads a database whose new usage is still only in its WAL', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const dataDir = join(root, 'data', 'opencode')
    const dbPath = join(dataDir, 'opencode.db')
    writeStore(dataDir, 'ses_wal', worktreePath, 10)
    const worktrees = [
      { repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }
    ]
    // OpenCode keeps its database open in WAL mode, so turns land in opencode.db-wal first.
    const writer = new SyncDatabase(dbPath)
    try {
      writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0')
      const setTokens = writer.prepare('UPDATE session_v2 SET tokens_input = ?')
      const scan = async (previous: ScanResult) =>
        scanOpenCodeUsageDatabases(worktrees, previous.processedDatabases)
      const inputTokens = (result: ScanResult) =>
        result.sessions.map((session) => session.totalInputTokens)

      const first = await scanOpenCodeUsageDatabases(worktrees, [])
      const mainBefore = statSync(dbPath)
      setTokens.run(50)
      const mainAfter = statSync(dbPath)
      expect([mainAfter.mtimeMs, mainAfter.size]).toEqual([mainBefore.mtimeMs, mainBefore.size])
      const walOnly = await scan(first)
      expect(inputTokens(walOnly)).toEqual([50])

      setTokens.run(70)
      writer.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      expect(statSync(`${dbPath}-wal`).size).toBe(0)
      const checkpointed = await scan(walOnly)
      expect(inputTokens(checkpointed)).toEqual([70])

      const unchanged = await scan(checkpointed)
      expect(unchanged.processedDatabases[0]).toBe(checkpointed.processedDatabases[0])
    } finally {
      writer.close()
    }
  })

  it('keeps scanning when a discovered database disappears mid-scan', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const dataDir = join(root, 'data', 'opencode')
    const livePath = join(dataDir, 'opencode.db')
    const backupPath = join(dataDir, 'opencode-backup.db')
    const day = new Date(2026, 2, 10, 12).getTime()
    writeOpenCodeUsageDatabase(livePath, {
      generation: 'v2-only',
      v2Sessions: [
        { id: 'ses_live', directory: worktreePath, timeCreated: day, cost: 1.5, tokensInput: 40 }
      ]
    })
    writeOpenCodeUsageDatabase(backupPath, {
      generation: 'v2-only',
      v2Sessions: [
        {
          id: 'ses_backup',
          directory: worktreePath,
          timeCreated: day,
          cost: 2.5,
          tokensInput: 60
        }
      ]
    })

    let removed = false
    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      [],
      () => {
        if (!removed) {
          removed = true
          rmSync(backupPath)
        }
      }
    )

    expect(result.processedDatabases.map((database) => database.path)).toEqual([livePath])
    expect(
      result.sessions.map((session) => [
        session.sessionId,
        session.totalInputTokens,
        session.estimatedCostUsd
      ])
    ).toEqual([['ses_live', 40, 1.5]])
    expect(
      result.dailyAggregates.map((row) => [row.day, row.inputTokens, row.estimatedCostUsd])
    ).toEqual([['2026-03-10', 40, 1.5]])
  })

  it('re-lists so a cached backup reclaims deferred sessions when the live owner disappears mid-scan', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const accountDir = join(root, 'account-a')
    const dataDir = join(root, 'data', 'opencode')
    const livePath = join(dataDir, 'opencode.db')
    const backupPath = join(dataDir, 'opencode-backup.db')
    const day = new Date(2026, 2, 11, 12).getTime()
    const worktrees = [
      { repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }
    ]
    const sharedSession = {
      id: 'ses_shared',
      directory: worktreePath,
      timeCreated: day,
      cost: 3,
      tokensInput: 100
    }
    writeOpenCodeUsageDatabase(livePath, {
      generation: 'v2-only',
      v2Sessions: [sharedSession]
    })
    writeOpenCodeUsageDatabase(backupPath, {
      generation: 'v2-only',
      v2Sessions: [sharedSession]
    })

    const first = await scanOpenCodeUsageDatabases(worktrees, [], undefined, [accountDir])
    expect(
      first.processedDatabases.map((database) => [
        database.path,
        database.ownedSessionIds,
        database.hasDeferredClaims
      ])
    ).toEqual([
      [backupPath, [], true],
      [livePath, ['ses_shared'], false]
    ])

    // `account-a/opencode.db` sorts ahead of `data/opencode/opencode.db`; enlarge `livePath` so
    // both parse while `backupPath` stays cached with `hasDeferredClaims: true`.
    writeOpenCodeUsageDatabase(join(accountDir, 'opencode.db'), {
      generation: 'v2-only',
      v2Sessions: [
        {
          id: 'ses_account',
          directory: worktreePath,
          timeCreated: day + 60_000,
          cost: 1,
          tokensInput: 25
        }
      ]
    })
    rmSync(livePath)
    writeOpenCodeUsageDatabase(livePath, {
      generation: 'v2-only',
      v2Sessions: [{ ...sharedSession, title: 'x'.repeat(8192) }]
    })

    let removed = false
    const second = await scanOpenCodeUsageDatabases(
      worktrees,
      first.processedDatabases,
      () => {
        if (!removed) {
          removed = true
          rmSync(livePath)
        }
      },
      [accountDir]
    )

    expect(
      second.sessions.map((session) => [
        session.sessionId,
        session.totalInputTokens,
        session.estimatedCostUsd
      ])
    ).toEqual([
      ['ses_account', 25, 1],
      ['ses_shared', 100, 3]
    ])
    expect(
      second.dailyAggregates.map((row) => [row.day, row.inputTokens, row.estimatedCostUsd])
    ).toEqual([['2026-03-11', 125, 4]])
  })

  it('rejects a corrupt database instead of treating it as absent', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const dataDir = join(root, 'data', 'opencode')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'opencode.db'), 'not a sqlite database')

    await expect(
      scanOpenCodeUsageDatabases(
        [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
        []
      )
    ).rejects.toThrow(/not a database/i)
  })
})
