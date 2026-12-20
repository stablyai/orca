import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { readClaudeDesktopSessionStates } from './claude-desktop-session-records'
import { codexHomeOfRollout, readCodexThreadStates } from './codex-thread-state'
import { readCodexThreadStates as readInWorker } from '../../foreign-sqlite-readers/readers/codex-thread-states'
import type { CodexThreadStatesQuery } from '../../foreign-sqlite-readers/codex-thread-states-result'
import { parseClaudeSessionContent } from '../scanners/claude/session-scanner-primary-parsers'
import { withProviderAppStates } from './provider-app-session-state'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-provider-app-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('provider app session state', () => {
  it('reads scheduled and archived flags from Claude desktop records, re-reading changed ones', async () => {
    const orgDir = join(tempDir(), 'account', 'org')
    mkdirSync(orgDir, { recursive: true })
    const write = (name: string, record: Record<string, string | boolean>) =>
      writeFileSync(join(orgDir, name), JSON.stringify(record))
    write('local_aaaa.json', { cliSessionId: 'chat', isArchived: false })
    write('local_bbbb.json', { cliSessionId: 'run', scheduledTaskId: 'daily', isArchived: true })
    write('local_cccc.json', { isArchived: true })
    write('scheduled-tasks.json', { cliSessionId: 'not-a-record' })
    const root = join(orgDir, '..', '..')

    const states = await readClaudeDesktopSessionStates(root)
    expect(Object.fromEntries(states)).toEqual({
      chat: { automation: false, archived: false },
      run: { automation: true, archived: true }
    })

    write('local_aaaa.json', { cliSessionId: 'chat', isArchived: true, padding: 'changed' })
    expect((await readClaudeDesktopSessionStates(root)).get('chat')).toEqual({
      automation: false,
      archived: true
    })
  })

  it('reads exec and archived threads from the one Codex state database, and unknown with two', async () => {
    // A developer's own CODEX_SQLITE_HOME would point the reader away from the fixture.
    vi.stubEnv('CODEX_SQLITE_HOME', '')
    const home = tempDir()
    const dbPath = join(home, 'state_5.sqlite')
    const db = new SyncDatabase(dbPath)
    // No thread_source column: Codex databases from before that migration.
    db.exec(
      'CREATE TABLE threads (id TEXT PRIMARY KEY, source TEXT, archived INTEGER, cwd TEXT, title TEXT, name TEXT, updated_at_ms INTEGER, is_pinned INTEGER)'
    )
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    insert.run('app', 'vscode', 0, '/repo', 'first line\nmore', null, 2, 0)
    insert.run('headless', 'exec', 0, '/repo', 'job', null, 3, 0)
    insert.run('old', 'cli', 1, '/repo', 'old', 'Old chat', 1, 0)
    db.close()
    const asked: string[][] = []
    const worker = async (query: CodexThreadStatesQuery) => {
      asked.push(query.threadIds)
      return readInWorker(query)
    }

    const ids = ['app', 'headless', 'old', 'gone']
    expect(Object.fromEntries(await readCodexThreadStates(home, ids, worker))).toEqual({
      app: { automation: false, archived: false },
      headless: { automation: true, archived: false },
      old: { automation: false, archived: true }
    })
    expect(
      readInWorker({ codexHome: home, sqliteHomeEnv: null, threadIds: [], appThreads: true })
        .appThreads
    ).toEqual([{ id: 'app', cwd: '/repo', title: 'first line', updatedAtMs: 2, pinned: false }])
    const archive = new SyncDatabase(dbPath)
    archive.exec("UPDATE threads SET archived = 1 WHERE id = 'app'")
    archive.close()
    expect((await readCodexThreadStates(home, ids, worker)).get('app')?.archived).toBe(true)
    expect(asked).toEqual([ids, ['gone']])
    // CODEX_SQLITE_HOME now names another database: cached answers about the first one must not carry over.
    const moved = tempDir()
    const other = new SyncDatabase(join(moved, 'state_5.sqlite'))
    other.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, source TEXT, archived INTEGER)')
    other.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('app', 'exec', 0)
    other.close()
    vi.stubEnv('CODEX_SQLITE_HOME', moved)
    expect(Object.fromEntries(await readCodexThreadStates(home, ids, worker))).toEqual({
      app: { automation: true, archived: false }
    })
    vi.stubEnv('CODEX_SQLITE_HOME', '')
    // After a downgrade the older database may be the live one, so neither is trusted.
    writeFileSync(join(home, 'state_4.sqlite'), '')
    expect((await readCodexThreadStates(home, ids, worker)).size).toBe(0)
    expect((await readCodexThreadStates(tempDir(), ['app'], worker)).size).toBe(0)
  })

  it('finds the Codex home of live and archived rollouts', () => {
    const home = join(tempDir(), '.codex')
    expect(codexHomeOfRollout(join(home, 'sessions', '2026', '12', '08', 'rollout-x.jsonl'))).toBe(
      home
    )
    expect(codexHomeOfRollout(join(home, 'archived_sessions', 'rollout-x.jsonl'))).toBe(home)
    expect(codexHomeOfRollout(join(home, 'other', 'rollout-x.jsonl'))).toBeNull()
  })

  it('hides Claude runs that only ever ran headless, keeping ones resumed interactively', async () => {
    const turn = (entrypoint: string) =>
      JSON.stringify({
        type: 'user',
        sessionId: 'run',
        entrypoint,
        timestamp: '2026-12-09T10:00:00.000Z',
        message: { role: 'user', content: 'judge this' }
      })
    const file = {
      path: '/home/me/.claude/projects/p/run.jsonl',
      mtimeMs: 1,
      modifiedAt: '2026-12-09T10:00:00.000Z'
    }
    const headless = await parseClaudeSessionContent(
      file,
      `${turn('sdk-cli')}
${turn('sdk-cli')}`,
      'linux'
    )
    const resumed = await parseClaudeSessionContent(
      file,
      `${turn('sdk-cli')}
${turn('claude-desktop')}`,
      'linux'
    )
    expect(headless?.launchedHeadless).toBe(true)
    expect(resumed?.launchedHeadless).toBeUndefined()

    const result = await withProviderAppStates(
      { sessions: [headless!, resumed!], issues: [], scannedAt: '' },
      { claude: async () => new Map(), codex: async () => new Map() }
    )
    expect(result.sessions.map((session) => session.providerApp)).toEqual([
      { automation: true, archived: false },
      undefined
    ])
  })
})
