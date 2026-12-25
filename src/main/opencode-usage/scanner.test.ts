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
