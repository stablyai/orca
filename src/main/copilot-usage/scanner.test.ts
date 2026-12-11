import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import { writeCopilotUsageDatabase } from './copilot-usage-sqlite-fixture'
import { COPILOT_SELECTED_COLUMNS, iterateCopilotUsageRows } from './copilot-usage-row-queries'
import { scanCopilotUsageDatabases } from './scanner'
import { normalizeCopilotUsagePersistedDatabases } from './persisted-database-normalization'
import type { CopilotUsagePersistedDatabase } from './types'
import { readUsageSourceCache, writeUsageSourceCache } from '../usage/cache/usage-source-cache-file'
import { getUsageWorktreeFingerprint } from '../usage/worktree-attribution/usage-worktree-refs'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-copilot-usage-scan-')))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('scanCopilotUsageDatabases', () => {
  it('reads assistant_usage_events from COPILOT_HOME and attributes cwd to worktrees', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    const copilotHome = join(root, 'copilot-home')
    const dbPath = join(copilotHome, 'session-store.db')
    vi.stubEnv('COPILOT_HOME', copilotHome)
    writeCopilotUsageDatabase(dbPath, [
      {
        sessionId: 'session-1',
        cwd: worktreePath,
        eventId: 'evt-1',
        inputTokens: 100,
        outputTokens: 25,
        cacheWriteTokens: 40,
        createdAt: '2026-05-01T10:00:00.000Z'
      }
    ])

    const result = await scanCopilotUsageDatabases(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      []
    )

    expect(result.processedDatabases).toHaveLength(1)
    expect(result.sessions).toEqual([
      expect.objectContaining({
        sessionId: 'session-1',
        primaryWorktreeId: 'wt-1',
        totalInputTokens: 100,
        totalOutputTokens: 25,
        eventCount: 1
      })
    ])
  })

  it('counts identical null event_id rows within a store once across mirrored stores', async () => {
    const copilotHome = join(root, 'copilot-home')
    const wslHome = join(root, 'wsl-home')
    const repeated = { sessionId: 'session-1', inputTokens: 10, outputTokens: 1 }
    const rows = [repeated, repeated, { sessionId: 'session-1', inputTokens: 20, outputTokens: 2 }]
    writeCopilotUsageDatabase(join(copilotHome, 'session-store.db'), rows)
    writeCopilotUsageDatabase(join(wslHome, '.copilot', 'session-store.db'), rows)

    const result = await scanCopilotUsageDatabases(
      [],
      [],
      undefined,
      { COPILOT_HOME: copilotHome },
      [wslHome]
    )

    expect(result.processedDatabases.map((database) => database.hasDeferredClaims)).toEqual([
      false,
      true
    ])
    expect(result.sessions[0]).toMatchObject({ eventCount: 3, totalTokens: 44 })
  })

  it('keeps distinct null event_id rows from different stores even when row ids match', async () => {
    const copilotHome = join(root, 'copilot-home')
    const wslHome = join(root, 'wsl-home')
    writeCopilotUsageDatabase(join(copilotHome, 'session-store.db'), [
      { sessionId: 'session-1', inputTokens: 10, outputTokens: 1 }
    ])
    writeCopilotUsageDatabase(join(wslHome, '.copilot', 'session-store.db'), [
      { sessionId: 'session-1', inputTokens: 20, outputTokens: 2 }
    ])

    const result = await scanCopilotUsageDatabases(
      [],
      [],
      undefined,
      { COPILOT_HOME: copilotHome },
      [wslHome]
    )

    expect(result.sessions[0]).toMatchObject({ eventCount: 2, totalTokens: 33 })
  })

  it('reattributes an unchanged store after its worktree is renamed', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    const copilotHome = join(root, 'copilot-home')
    writeCopilotUsageDatabase(join(copilotHome, 'session-store.db'), [
      { sessionId: 'session-1', cwd: worktreePath, eventId: 'evt-1', inputTokens: 10 }
    ])
    // Round-trips the real source cache so the worktree-change reread marker is applied.
    const scan = async (displayName: string) => {
      const rows = [{ worktreeId: 'wt-1', path: worktreePath, displayName }]
      const ref = {
        path: join(root, 'sources.json'),
        schemaVersion: 7,
        worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo-1', rows]]))
      }
      const previous = normalizeCopilotUsagePersistedDatabases(
        await readUsageSourceCache<CopilotUsagePersistedDatabase>(ref)
      )
      const result = await scanCopilotUsageDatabases(
        rows.map((row) => ({ repoId: 'repo-1', ...row })),
        previous,
        undefined,
        { COPILOT_HOME: copilotHome }
      )
      await writeUsageSourceCache(ref, result.processedDatabases)
      return result.dailyAggregates.map((day) => day.projectLabel)
    }

    expect(await scan('before')).toEqual(['before'])
    expect(await scan('after')).toEqual(['after'])
  })

  it('returns empty when the store is missing', async () => {
    const result = await scanCopilotUsageDatabases([], [], undefined, {
      COPILOT_HOME: join(root, 'absent')
    })
    expect(result).toEqual({ processedDatabases: [], sessions: [], dailyAggregates: [] })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'surfaces permission errors instead of reporting no usage',
    async () => {
      const copilotHome = join(root, 'copilot-home')
      writeCopilotUsageDatabase(join(copilotHome, 'session-store.db'), [
        { sessionId: 'session-1', inputTokens: 10, outputTokens: 1 }
      ])
      chmodSync(copilotHome, 0o000)
      try {
        await expect(
          scanCopilotUsageDatabases([], [], undefined, { COPILOT_HOME: copilotHome })
        ).rejects.toMatchObject({ code: 'EACCES' })
      } finally {
        chmodSync(copilotHome, 0o755)
      }
    }
  )

  it('reads schemas that lack optional columns and the sessions table', async () => {
    const copilotHome = join(root, 'copilot-home')
    mkdirSync(copilotHome, { recursive: true })
    const db = new SyncDatabase(join(copilotHome, 'session-store.db'))
    try {
      db.exec(`CREATE TABLE assistant_usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        created_at TEXT
      )`)
      db.prepare(
        `INSERT INTO assistant_usage_events (session_id, input_tokens, output_tokens, created_at)
         VALUES ('session-1', 40, 4, '2026-05-01T10:00:00.000Z')`
      ).run()
    } finally {
      db.close()
    }

    const result = await scanCopilotUsageDatabases([], [], undefined, {
      COPILOT_HOME: copilotHome
    })

    expect(result.sessions).toEqual([
      expect.objectContaining({ sessionId: 'session-1', totalTokens: 44, eventCount: 1 })
    ])
  })

  it('never reads free-text columns across the security boundary', async () => {
    const sentinel = 'ORCA_SENTINEL_PRIVATE_TEXT'
    const copilotHome = join(root, 'copilot-home')
    const dbPath = join(copilotHome, 'session-store.db')
    writeCopilotUsageDatabase(dbPath, [
      { sessionId: 'session-1', eventId: 'evt-1', inputTokens: 10, outputTokens: 1 }
    ])
    const writer = new SyncDatabase(dbPath)
    try {
      writer.prepare('UPDATE assistant_usage_events SET token_details_json = ?').run(sentinel)
      writer.prepare('UPDATE sessions SET summary = ?, repository = ?').run(sentinel, sentinel)
      writer.exec('ALTER TABLE assistant_usage_events ADD COLUMN message TEXT')
      writer.prepare('UPDATE assistant_usage_events SET message = ?').run(sentinel)
      const rows = [...iterateCopilotUsageRows(writer)]
      expect(rows).toHaveLength(1)
      for (const key of Object.keys(rows[0] ?? {})) {
        expect(COPILOT_SELECTED_COLUMNS).toContain(key)
      }
      expect(JSON.stringify(rows)).not.toContain(sentinel)
    } finally {
      writer.close()
    }

    const result = await scanCopilotUsageDatabases([], [], undefined, {
      COPILOT_HOME: copilotHome
    })
    expect(result.sessions).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain(sentinel)
  })

  it('reparses a store with deferred claims and reuses an unchanged owner', async () => {
    const copilotHome = join(root, 'copilot-home')
    const wslHome = join(root, 'wsl-home')
    const shared = {
      sessionId: 'session-1',
      eventId: 'evt-1',
      inputTokens: 10,
      outputTokens: 1
    }
    writeCopilotUsageDatabase(join(copilotHome, 'session-store.db'), [shared])
    writeCopilotUsageDatabase(join(wslHome, '.copilot', 'session-store.db'), [shared])
    const env = { COPILOT_HOME: copilotHome }

    const first = await scanCopilotUsageDatabases([], [], undefined, env, [wslHome])
    expect(first.processedDatabases.map((database) => database.hasDeferredClaims)).toEqual([
      false,
      true
    ])
    // The duplicated event counts once, from the host store.
    expect(first.sessions[0]).toMatchObject({ eventCount: 1, totalTokens: 11 })

    const second = await scanCopilotUsageDatabases([], first.processedDatabases, undefined, env, [
      wslHome
    ])
    expect(second.processedDatabases[0]).toBe(first.processedDatabases[0])
    expect(second.processedDatabases[1]).not.toBe(first.processedDatabases[1])
    expect(second.sessions[0]).toMatchObject({ eventCount: 1, totalTokens: 11 })
  })

  it('skips an unreadable WSL store but keeps host usage', async () => {
    const copilotHome = join(root, 'copilot-home')
    writeCopilotUsageDatabase(join(copilotHome, 'session-store.db'), [
      { sessionId: 'session-1', eventId: 'evt-1', inputTokens: 10, outputTokens: 1 }
    ])
    const wslHome = join(root, 'wsl-home')
    // A directory where the database file should be makes the open fail.
    mkdirSync(join(wslHome, '.copilot', 'session-store.db'), { recursive: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await scanCopilotUsageDatabases(
      [],
      [],
      undefined,
      { COPILOT_HOME: copilotHome },
      [wslHome]
    )

    expect(result.processedDatabases).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({ totalTokens: 11 })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
