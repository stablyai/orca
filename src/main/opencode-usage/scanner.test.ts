import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeOpenCodeUsageDatabase } from './opencode-usage-sqlite-fixture'
import { scanOpenCodeUsageDatabases } from './scanner'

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
})
