import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { SessionParseCacheDatabase } from './session-parse-cache-database'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from './session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from './session-parse-cache-store'
import { sessionParseCacheDatabasePath } from './session-parse-cache-version-files'
import { createSessionParseStats, parseAgentSessionFileCached } from './session-scanner-parse-cache'

const TRANSCRIPT = JSON.stringify({
  id: 'jcode-1',
  working_dir: '/repo',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:01:00.000Z',
  messages: [
    {
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>\nWorkspace rules\n</system-reminder>' }],
      token_usage: { input_tokens: 500, output_tokens: 0 }
    },
    {
      role: 'user',
      content: [{ type: 'text', text: 'Fix the login redirect' }],
      token_usage: { input_tokens: 40, output_tokens: 0 }
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Updated the redirect handler.' }],
      token_usage: { input_tokens: 100, output_tokens: 20 }
    }
  ]
})

// The row v1.4.304 cached for TRANSCRIPT, which counted the reminder.
const V1_4_304_SESSION = (path: string, modifiedAt: string) => ({
  id: `local:jcode:jcode-1:${path}`,
  executionHostId: 'local',
  agent: 'jcode',
  sessionId: 'jcode-1',
  title: 'Fix the login redirect',
  cwd: '/repo',
  branch: null,
  model: null,
  filePath: path,
  codexHome: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:01:00.000Z',
  modifiedAt,
  messageCount: 3,
  totalTokens: 660,
  previewMessages: [
    { role: 'user', text: 'Fix the login redirect', timestamp: null },
    { role: 'assistant', text: 'Updated the redirect handler.', timestamp: null }
  ],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: "cd '/repo' && jcode --resume 'jcode-1'",
  subagent: null
})

let root: string

beforeEach(async () => {
  resetSessionParseCacheForTests()
  resetSessionParseCachePersistenceForTests()
  root = await mkdtemp(join(tmpdir(), 'orca-jcode-reminder-repair-'))
})

afterEach(async () => {
  resetSessionParseCachePersistenceForTests()
  await rm(root, { recursive: true, force: true })
})

it('reparses a jcode session cached while injected reminders were still counted', async () => {
  const path = join(root, 'jcode-1.json')
  await writeFile(path, TRANSCRIPT)
  const fileStat = await stat(path)
  const modifiedAt = fileStat.mtime.toISOString()
  const databasePath = sessionParseCacheDatabasePath(root)
  const seeded = new SessionParseCacheDatabase(databasePath)
  seeded.write(
    [
      [
        path,
        {
          mtimeMs: fileStat.mtimeMs,
          sizeBytes: fileStat.size,
          platform: 'linux',
          session: JSON.parse(JSON.stringify(V1_4_304_SESSION(path, modifiedAt)))
        }
      ]
    ],
    1
  )
  seeded.close()
  const raw = new SyncDatabase(databasePath)
  raw.prepare('DELETE FROM meta WHERE key = ?').run('jcode_system_reminder_rows_version')
  raw.close()

  initSessionParseCachePersistence({
    filePath: join(root, 'session-parse-cache.json'),
    appVersion: 'test'
  })
  const stats = createSessionParseStats()
  const session = await parseAgentSessionFileCached(
    {
      agent: 'jcode',
      file: { path, mtimeMs: fileStat.mtimeMs, modifiedAt, sizeBytes: fileStat.size },
      codexHome: null
    },
    'linux',
    stats
  )
  await flushSessionParseCachePersist()

  expect(stats).toMatchObject({ fullParses: 1, reused: 0 })
  expect(session).toMatchObject({ messageCount: 2, totalTokens: 160 })
})
