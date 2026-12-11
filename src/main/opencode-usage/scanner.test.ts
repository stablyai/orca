import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync
} from 'node:fs'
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

  it('rereads a database replaced by a same-size copy that keeps its mtime', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    vi.stubEnv('OPENCODE_DB', '')
    vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
    const dataDir = join(root, 'data', 'opencode')
    const dbPath = join(dataDir, 'opencode.db')
    writeStore(dataDir, 'ses_restore', worktreePath, 10)
    const worktrees = [
      { repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }
    ]
    // A fixed whole-second mtime, so the replacement can reproduce it exactly (not a clock read).
    const pinnedMtimeSeconds = 1_700_000_000
    utimesSync(dbPath, pinnedMtimeSeconds, pinnedMtimeSeconds)
    const first = await scanOpenCodeUsageDatabases(worktrees, [])
    expect(first.sessions.map((session) => session.totalInputTokens)).toEqual([10])
    const before = statSync(dbPath)

    // A timestamp-preserving same-size restore: swap in new data (new inode), then restore the mtime.
    const staged = join(root, 'staged.db')
    writeOpenCodeUsageDatabase(staged, {
      generation: 'v2-only',
      v2Sessions: [{ id: 'ses_restore', directory: worktreePath, tokensInput: 70 }]
    })
    renameSync(staged, dbPath)
    utimesSync(dbPath, pinnedMtimeSeconds, pinnedMtimeSeconds)
    const after = statSync(dbPath)
    expect([after.mtimeMs, after.size]).toEqual([before.mtimeMs, before.size])

    const rescanned = await scanOpenCodeUsageDatabases(worktrees, first.processedDatabases)
    expect(rescanned.sessions.map((session) => session.totalInputTokens)).toEqual([70])
  })
})
