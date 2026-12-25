import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openSessionSearchDatabase } from '../../../ai-vault-search/storage/session-search-schema'
import SyncDatabase from '../../../sqlite/sync-database'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
import { withFullFirstUserPromptCapture } from '../../prompts/session-scanner-first-user-prompt-capture'
import type { TranscriptMessage } from '../../transcripts/session-transcript-consumers'
import { parseOpenCodeSessionFile } from './session-scanner-opencode-parser'
import { captureOpenCodeSqliteSession } from './sqlite/session-scanner-opencode-sqlite-capture'
import { writeOpenCodeSqliteDatabase } from './sqlite/session-scanner-opencode-sqlite-fixture'

// What OpenCode 1.x saves for the prompt "Fix the port in @config.json".
const TURNS = [
  {
    role: 'user',
    parts: [
      { type: 'text', text: 'Fix the port in @config.json' },
      {
        type: 'text',
        synthetic: true,
        text: 'Called the Read tool with the following input: {"filePath":"/repo/config.json"}'
      },
      { type: 'text', synthetic: true, text: '1: {"port": 8080}' }
    ]
  },
  { role: 'assistant', parts: [{ type: 'text', text: 'The port is now 3000.' }] }
] as const

const SHOWN = [
  { role: 'user', text: 'Fix the port in @config.json' },
  { role: 'assistant', text: 'The port is now 3000.' }
]

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-opencode-synthetic-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const roleAndText = (rows: readonly { role: string; text: string }[] | undefined) =>
  rows?.map(({ role, text }) => ({ role, text }))

it('leaves the contents of a mentioned file out of a SQLite session', async () => {
  const dbPath = join(root, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [{ id: 'ses_1', turns: TURNS }])

  const { session, messages } = await withFullFirstUserPromptCapture(() =>
    captureOpenCodeSqliteSession({ dbPath, sessionId: 'ses_1', platform: 'linux' })
  )

  expect(session?.firstUserPrompt).toBe('Fix the port in @config.json')
  expect(roleAndText(session?.previewMessages)).toEqual(SHOWN)
  expect(roleAndText(messages)).toEqual(SHOWN)
})

it('leaves the contents of a mentioned file out of a legacy JSON session', async () => {
  const put = async (path: string, record: unknown): Promise<void> => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(record))
  }
  const path = join(root, 'session', 'project', 'ses_1.json')
  await put(path, { id: 'ses_1', directory: root, time: { created: 1 } })
  for (const [index, { role, parts }] of TURNS.entries()) {
    await put(join(root, 'message', 'ses_1', `msg_${index}.json`), {
      role,
      time: { created: index + 1 }
    })
    for (const [partIndex, part] of parts.entries()) {
      await put(join(root, 'part', `msg_${index}`, `prt_${partIndex}.json`), part)
    }
  }

  const messages: TranscriptMessage[] = []
  const session = await withFullFirstUserPromptCapture(() =>
    parseOpenCodeSessionFile(
      { path, mtimeMs: 2, modifiedAt: '2026-07-15T10:00:00.000Z' },
      'linux',
      { active: true, push: (message) => messages.push(message) }
    )
  )

  expect(session?.firstUserPrompt).toBe('Fix the port in @config.json')
  expect(roleAndText(session?.previewMessages)).toEqual(SHOWN)
  expect(roleAndText(messages)).toEqual(SHOWN)
})

it('rereads OpenCode sessions saved before synthetic text was skipped', async () => {
  const dbPath = join(root, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [{ id: 'ses_1', turns: TURNS }])
  const { session } = await captureOpenCodeSqliteSession({
    dbPath,
    sessionId: 'ses_1',
    platform: 'linux'
  })
  if (!session) {
    throw new Error('the fixture session was not read')
  }
  const cachePath = join(root, 'parse-cache.sqlite')
  const cache = new SessionParseCacheDatabase(cachePath)
  const entry = { mtimeMs: 1, sizeBytes: null, platform: 'linux' as const }
  cache.write(
    [
      ['opencode', { ...entry, session }],
      ['claude', { ...entry, session: { ...session, agent: 'claude' } }]
    ],
    1
  )
  cache.close()
  const searchPath = join(root, 'search.sqlite')
  const search = openSessionSearchDatabase(searchPath)
  for (const agent of ['opencode', 'claude']) {
    const row = search
      .prepare(
        'INSERT INTO sessions(agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)'
      )
      .run(agent, agent, agent, 'title', 'resume')
    search
      .prepare(
        `INSERT INTO files(path, byte_offset, mtime_ms, session_row_id, state, fail_count, failed_mtime_ms)
         VALUES (?, 0, 1, ?, 'failed', 3, 1)`
      )
      .run(agent, row.lastInsertRowid)
  }
  search.close()
  for (const [path, key] of [
    [cachePath, 'opencode_synthetic_text_rows_version'],
    [searchPath, 'opencode_synthetic_text_files_version']
  ]) {
    const raw = new SyncDatabase(path)
    raw.prepare('DELETE FROM meta WHERE key = ?').run(key)
    raw.close()
  }

  const reopenedCache = new SessionParseCacheDatabase(cachePath)
  const keptRows = ['opencode', 'claude'].filter((path) => reopenedCache.read(path))
  reopenedCache.close()
  const reopenedSearch = openSessionSearchDatabase(searchPath)
  const files = reopenedSearch
    .prepare('SELECT path, byte_offset, state, fail_count FROM files ORDER BY path')
    .all()
  reopenedSearch.close()

  expect(keptRows).toEqual(['claude'])
  expect(files).toEqual([
    { path: 'claude', byte_offset: 0, state: 'failed', fail_count: 3 },
    { path: 'opencode', byte_offset: -1, state: 'current', fail_count: 0 }
  ])
})
