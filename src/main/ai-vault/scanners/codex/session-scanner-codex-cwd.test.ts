import { appendFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from '../../parse-cache/session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import { sessionParseCacheDatabasePath } from '../../parse-cache/session-parse-cache-version-files'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../session-scanner'
import { parseCodexSessionFile } from './session-scanner-codex-parser'

const SESSION_ID = '019f0000-1111-7222-8333-444444444444'
const tempRoots: string[] = []

afterEach(async () => {
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(cwd: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-resumed-cwd-'))
  tempRoots.push(root)
  const roots = isolatedScanRoots(root)
  const file = join(roots.codexSessionsDir, `rollout-2026-05-01T10-00-00-${SESSION_ID}.jsonl`)
  await writeJsonlFile(file, [
    {
      timestamp: '2026-05-01T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: SESSION_ID, cwd, source: 'cli' }
    },
    {
      timestamp: '2026-05-01T10:00:01.000Z',
      type: 'event_msg',
      payload: { type: 'user_message', message: 'Continue the moved project' }
    }
  ])
  return { root, roots, file }
}

function settingsRecord(cwd: string, extraSettings: Record<string, unknown> = {}) {
  return {
    timestamp: '2026-05-01T10:00:02.000Z',
    type: 'event_msg',
    payload: {
      type: 'thread_settings_applied',
      thread_id: SESSION_ID,
      thread_settings: { cwd, ...extraSettings }
    }
  }
}

it.each([
  { platform: 'linux' as const, before: '/home/ada/before', after: '/home/ada/after' },
  { platform: 'win32' as const, before: 'C:\\work\\before', after: 'C:\\work\\after' }
])(
  'reads resumed Codex cwd before another turn on $platform',
  async ({ platform, before, after }) => {
    const { roots, file } = await fixture(before)
    const legacySettings = settingsRecord(after)
    // Older Codex histories did not attach the owning thread ID to settings snapshots.
    const legacyPayload = {
      type: 'thread_settings_applied',
      thread_settings: { cwd: after }
    }
    const parentSettings = settingsRecord('/parent/workspace')
    parentSettings.payload.thread_id = '019e0000-1111-7222-8333-444444444444'
    await appendFile(
      file,
      [{ ...legacySettings, payload: legacyPayload }, parentSettings, settingsRecord('')]
        .map((record) => `${JSON.stringify(record)}\n`)
        .join('')
    )
    const metadata = await stat(file)
    const direct = await parseCodexSessionFile(
      { path: file, mtimeMs: metadata.mtimeMs, sizeBytes: metadata.size },
      platform
    )
    expect(direct?.cwd).toBe(after)
    const scanned = await scanAiVaultSessions({ ...roots, platform, unlimited: true })
    expect(scanned.sessions.find((session) => session.sessionId === SESSION_ID)?.cwd).toBe(after)
  }
)

it('updates cached Codex cwd from a large appended settings snapshot', async () => {
  const { roots, file } = await fixture('/home/ada/before')
  await scanAiVaultSessions({ ...roots, unlimited: true })
  // Workspace roots and permissions can enlarge settings beyond the 1 KiB record fast path.
  await appendFile(
    file,
    `${JSON.stringify(settingsRecord('/home/ada/after', { runtime_workspace_roots: Array.from({ length: 40 }, (_, index) => `/home/ada/workspaces/dependency-${index}`) }))}\n`
  )
  const scanned = await scanAiVaultSessions({ ...roots, unlimited: true })
  expect(scanned.sessions.find((session) => session.sessionId === SESSION_ID)?.cwd).toBe(
    '/home/ada/after'
  )
})

it('finds a resumed Codex session in its new project outside the recency window', async () => {
  const { roots, file } = await fixture('/home/ada/before')
  await scanAiVaultSessions({ ...roots, unlimited: true })
  await appendFile(file, `${JSON.stringify(settingsRecord('/home/ada/after'))}\n`)
  await utimes(file, new Date('2026-05-02T00:00:00Z'), new Date('2026-05-02T00:00:00Z'))
  for (let index = 1; index <= 3; index++) {
    const sessionId = `019f0000-1111-7222-8333-44444444444${index}`
    const newerFile = join(roots.codexSessionsDir, `rollout-2026-06-01T10-00-00-${sessionId}.jsonl`)
    await writeJsonlFile(newerFile, [
      {
        timestamp: '2026-06-01T10:00:00.000Z',
        type: 'session_meta',
        payload: { id: sessionId, cwd: '/home/ada/other', source: 'cli' }
      },
      {
        timestamp: '2026-06-01T10:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'A more recent conversation' }
      }
    ])
    await utimes(newerFile, new Date('2026-06-02T00:00:00Z'), new Date('2026-06-02T00:00:00Z'))
  }
  const scanned = await scanAiVaultSessions({
    ...roots,
    limit: 1,
    scopeOnly: true,
    scopePaths: ['/home/ada/after']
  })
  expect(
    scanned.sessions.map((session) => ({ sessionId: session.sessionId, cwd: session.cwd }))
  ).toEqual([{ sessionId: SESSION_ID, cwd: '/home/ada/after' }])
})

it('repairs persisted Codex cwd rows and opening-record probes on upgrade', async () => {
  const { root, roots, file } = await fixture('/home/ada/before')
  const otherAgentFile = join(roots.claudeProjectsDir, 'project', 'claude-session.jsonl')
  await writeJsonlFile(otherAgentFile, [
    {
      type: 'user',
      sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      timestamp: '2026-05-01T10:00:00.000Z',
      cwd: '/home/ada/other',
      message: { role: 'user', content: 'Keep this cached conversation' }
    }
  ])
  const persistence = { filePath: join(root, 'session-parse-cache.json'), appVersion: 'test' }
  initSessionParseCachePersistence(persistence)
  await scanAiVaultSessions({ ...roots, unlimited: true })
  await flushSessionParseCachePersist()
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()

  await appendFile(file, `${JSON.stringify(settingsRecord('/home/ada/after'))}\n`)
  const metadata = await stat(file)
  const databasePath = sessionParseCacheDatabasePath(root)
  const oldCache = new Database(databasePath)
  try {
    // The old scanner cached the old cwd even after consuming the appended settings record.
    oldCache
      .prepare('UPDATE rows SET mtime_ms = ?, size_bytes = ? WHERE path = ?')
      .run(metadata.mtimeMs, metadata.size, file)
    oldCache.prepare("DELETE FROM meta WHERE key = 'codex_thread_settings_cwd_rows_version'").run()
    oldCache.prepare("UPDATE meta SET value = '1' WHERE key = 'scope_cwds_version'").run()
    oldCache
      .prepare(`INSERT INTO scope_cwds
      (path, mtime_ms, size_bytes, platform, sidecar, cwd, seen_at)
      VALUES (?, ?, ?, ?, NULL, '/home/ada/before', ?)`)
      .run(file, metadata.mtimeMs, metadata.size, process.platform, metadata.mtimeMs)
  } finally {
    oldCache.close()
  }

  const repaired = new SessionParseCacheDatabase(databasePath)
  try {
    expect(repaired.readScopeCwds([file]).found.size).toBe(0)
    expect(repaired.read(otherAgentFile)?.session?.agent).toBe('claude')
  } finally {
    repaired.close()
  }
  initSessionParseCachePersistence(persistence)
  const scanned = await scanAiVaultSessions({ ...roots, unlimited: true })
  expect(scanned.sessions.find((session) => session.sessionId === SESSION_ID)?.cwd).toBe(
    '/home/ada/after'
  )
})
