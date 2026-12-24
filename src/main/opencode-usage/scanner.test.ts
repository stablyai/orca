import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import {
  type OpenCodeUsageFixtureSpec,
  writeOpenCodeUsageDatabase
} from './opencode-usage-sqlite-fixture'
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
  it('attributes sessions from the default store and every managed account store', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'default-data'))
    writeStore(join(root, 'default-data', 'opencode'), 'ses_default', worktreePath, 10)
    const firstAccountDir = join(root, 'accounts', 'a1', 'data', 'opencode')
    const secondAccountDir = join(root, 'accounts', 'a2', 'data', 'opencode')
    writeStore(firstAccountDir, 'ses_a1', worktreePath, 100)
    writeStore(secondAccountDir, 'ses_a2', worktreePath, 1000)

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      [],
      undefined,
      [firstAccountDir, secondAccountDir, firstAccountDir, join(root, 'accounts', 'missing')]
    )

    expect(result.processedDatabases).toHaveLength(3)
    expect(
      result.sessions
        .map((session) => [session.sessionId, session.primaryWorktreeId, session.totalInputTokens])
        .sort()
    ).toEqual([
      ['ses_a1', 'wt-1', 100],
      ['ses_a2', 'wt-1', 1000],
      ['ses_default', 'wt-1', 10]
    ])
  })

  it('takes the model from the latest assistant message when the session row has none', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    writeOpenCodeUsageDatabase(join(root, 'data', 'opencode', 'opencode.db'), {
      generation: 'v2-only',
      v2Sessions: [
        { id: 'ses_acp', directory: worktreePath, model: null, tokensInput: 10 },
        { id: 'ses_tui', directory: worktreePath, tokensInput: 10 }
      ],
      assistantMessages: [
        { sessionId: 'ses_acp', model: 'claude-sonnet-4-5', timeCreated: 1_740_000_000_000 },
        { sessionId: 'ses_acp', model: 'claude-opus-4-5', timeCreated: 1_740_000_600_000 },
        { sessionId: 'ses_tui', model: 'claude-opus-4-5', timeCreated: 1_740_000_600_000 }
      ]
    })

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(
      result.sessions.map((session) => [session.sessionId, session.primaryModel]).sort()
    ).toEqual([
      ['ses_acp', 'anthropic/claude-opus-4-5'],
      ['ses_tui', 'anthropic/claude-sonnet-4-5']
    ])
  })

  it('keeps scanning when the latest assistant message holds malformed JSON', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    writeOpenCodeUsageDatabase(join(root, 'data', 'opencode', 'opencode.db'), {
      generation: 'v2-only',
      v2Sessions: [{ id: 'ses_bad', directory: worktreePath, model: null, tokensInput: 10 }],
      assistantMessages: [{ sessionId: 'ses_bad', rawData: '{not json' }]
    })

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(result.sessions.map((session) => [session.sessionId, session.primaryModel])).toEqual([
      ['ses_bad', 'Unknown model']
    ])
  })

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

  it('falls back to an earlier valid assistant model when newer rows are aborted, empty, or malformed', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    writeOpenCodeUsageDatabase(join(root, 'data', 'opencode', 'opencode.db'), {
      generation: 'v2-only',
      v2Sessions: [{ id: 'ses_fallback', directory: worktreePath, model: null, tokensInput: 10 }],
      assistantMessages: [
        { sessionId: 'ses_fallback', model: 'claude-sonnet-4-5', timeCreated: 1_740_000_000_000 },
        { sessionId: 'ses_fallback', rawData: '{"aborted":true}', timeCreated: 1_740_000_100_000 },
        { sessionId: 'ses_fallback', rawData: '{"model":""}', timeCreated: 1_740_000_200_000 },
        { sessionId: 'ses_fallback', rawData: '{not json', timeCreated: 1_740_000_300_000 }
      ]
    })

    const result = await scanOpenCodeUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(result.sessions.map((session) => [session.sessionId, session.primaryModel])).toEqual([
      ['ses_fallback', 'anthropic/claude-sonnet-4-5']
    ])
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
        { ...session, id: 'fork', timeCreated: noon(6), cost: 1.3, tokensInput: 30 }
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
      ['2026-03-07', 'haiku', 1, 0.5, 10]
    ])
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
})
