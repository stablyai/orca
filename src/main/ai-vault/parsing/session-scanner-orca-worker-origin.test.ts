import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { buildWindowsDispatchBriefPointer } from '#shared/orchestration/workers/dispatch-brief-pointer'
import { parseCodebuddySessionFile } from '../scanners/codebuddy/session-scanner-codebuddy-parser'
import { parseCursorSessionFile } from '../scanners/cursor/session-scanner-cursor-parser'
import { parseHermesSqliteSession } from '../scanners/hermes/session-scanner-hermes-sqlite'
import { parseOpenCodeSessionFile } from '../scanners/opencode/session-scanner-opencode-parser'
import { writeOpenCodeSqliteDatabase } from '../scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture'
import { parseOpenCodeSqliteSession } from '../scanners/opencode/sqlite/session-scanner-opencode-sqlite'
import { parseOpenCode2SqliteSession } from '../scanners/opencode2/session-scanner-opencode2-sqlite'
import type { FileWithMtime } from '../session-scanner-types'

const DISPATCH_PROMPT = [
  'You are working inside Orca, a multi-agent IDE.',
  'Your task ID is: task-42',
  '=== TASK ===',
  'Fix sidebar crash when closing a split pane'
].join('\n')
const TASK_TITLE = 'Fix sidebar crash when closing a split pane'

type Turn = { role: 'user' | 'assistant'; text: string }

// Longer than every scanner's preview window, so the opening turn needs its own read.
function longSession(opening: string, latestUserText = 'Continue'): Turn[] {
  return [
    { role: 'user', text: opening },
    ...Array.from({ length: 14 }, (_, index): Turn => {
      return { role: index % 2 === 0 ? 'assistant' : 'user', text: `Turn ${index}` }
    }),
    { role: 'user', text: latestUserText }
  ]
}

const WORKER_TURNS = longSession(buildWindowsDispatchBriefPointer('ctx_worker_99'))
const QUOTING_TURNS = longSession('Why did this prompt look strange?', DISPATCH_PROMPT)

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-worker-origin-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeSessionFile(path: string, content: string): Promise<FileWithMtime> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  const info = await stat(path)
  return {
    path,
    mtimeMs: info.mtimeMs,
    modifiedAt: info.mtime.toISOString(),
    sizeBytes: info.size
  }
}

async function parseOpenCodeSqlite(turns: readonly Turn[]) {
  const dbPath = join(root, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [
    { id: 's1', title: '', turns: turns.map(({ role, text }) => ({ role, parts: [text] })) }
  ])
  return parseOpenCodeSqliteSession({ dbPath, sessionId: 's1', platform: 'linux' })
}

async function parseOpenCode2Sqlite(turns: readonly Turn[]) {
  const dbPath = join(root, 'opencode-next.db')
  const db = new SyncDatabase(dbPath)
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT
    );
    INSERT INTO session_v2 VALUES ('s1', '', '/repo', 1000, 9000);
  `)
  const insert = db.prepare("INSERT INTO session_message VALUES (?, 's1', ?, ?, ?, ?)")
  turns.forEach(({ role, text }, index) => {
    insert.run(`m${index}`, role, index, 1000 + index, JSON.stringify({ text }))
  })
  db.close()
  return parseOpenCode2SqliteSession({ dbPath, sessionId: 's1', platform: 'linux' })
}

async function parseOpenCodeJson(turns: readonly Turn[]) {
  const storage = join(root, 'storage')
  for (const [index, { role, text }] of turns.entries()) {
    const key = String(index).padStart(3, '0')
    await writeSessionFile(
      join(storage, 'message', 's1', `${key}.json`),
      JSON.stringify({ role, time: { created: 1000 + index } })
    )
    await writeSessionFile(
      join(storage, 'part', key, 'p0.json'),
      JSON.stringify({ type: 'text', text })
    )
  }
  return parseOpenCodeSessionFile(
    await writeSessionFile(
      join(storage, 'session', 'proj-1', 's1.json'),
      JSON.stringify({ id: 's1', directory: '/repo', time: { created: 1000, updated: 9000 } })
    )
  )
}

async function parseHermes(turns: readonly Turn[]) {
  const dbPath = join(root, 'state.db')
  const db = new SyncDatabase(dbPath)
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, parent_session_id TEXT, started_at REAL NOT NULL, source TEXT,
      model TEXT, cwd TEXT, title TEXT, last_activity_at REAL,
      hidden INTEGER DEFAULT 0, archived INTEGER DEFAULT 0
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT, timestamp REAL NOT NULL
    );
    INSERT INTO sessions (id, started_at, source, cwd) VALUES ('s1', 1700000000, 'cli', '/repo');
  `)
  const insert = db.prepare(
    "INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s1', ?, ?, ?)"
  )
  turns.forEach(({ role, text }, index) => {
    insert.run(role, text, 1700000001 + index)
  })
  db.close()
  return parseHermesSqliteSession({ dbPath, sessionId: 's1', platform: 'linux' })
}

describe('Orca worker origin and task title', () => {
  it.each([
    ['OpenCode SQLite', parseOpenCodeSqlite],
    ['OpenCode 2 SQLite', parseOpenCode2Sqlite],
    ['OpenCode JSON', parseOpenCodeJson],
    ['Hermes', parseHermes]
  ])('reads the opening turn outside the preview window: %s', async (_name, parse) => {
    const session = await parse(WORKER_TURNS)
    expect(session?.subagentSource).toBe('orca')
    expect(session?.title).toBe('ctx_worker_99')
  })

  it.each([
    ['OpenCode SQLite', parseOpenCodeSqlite],
    ['OpenCode 2 SQLite', parseOpenCode2Sqlite],
    ['OpenCode JSON', parseOpenCodeJson],
    ['Hermes', parseHermes]
  ])('ignores a dispatch prompt quoted in a later turn: %s', async (_name, parse) => {
    const session = await parse(QUOTING_TURNS)
    expect(session?.subagentSource).toBeUndefined()
    expect(session?.title).not.toBe(TASK_TITLE)
  })

  it('replaces a title derived from the dispatch prompt', async () => {
    const file = await writeSessionFile(
      join(root, 'cursor.jsonl'),
      JSON.stringify({ role: 'user', content: DISPATCH_PROMPT })
    )
    const session = await parseCursorSessionFile(file)
    expect(session?.subagentSource).toBe('orca')
    expect(session?.title).toBe(TASK_TITLE)
  })

  it('keeps a generated CodeBuddy title ahead of the task title', async () => {
    const prompt = JSON.stringify({
      type: 'message',
      sessionId: 'cb',
      role: 'user',
      content: DISPATCH_PROMPT
    })
    const aiTitle = JSON.stringify({ type: 'ai-title', sessionId: 'cb', aiTitle: 'Generated' })
    const untitled = await writeSessionFile(join(root, 'untitled.jsonl'), prompt)
    const titled = await writeSessionFile(join(root, 'titled.jsonl'), `${prompt}\n${aiTitle}`)
    expect((await parseCodebuddySessionFile(untitled))?.title).toBe(TASK_TITLE)
    expect((await parseCodebuddySessionFile(titled))?.title).toBe('Generated')
  })

  it('does not count CodeBuddy message records without a user or assistant role', async () => {
    const file = await writeSessionFile(
      join(root, 'codebuddy-roles.jsonl'),
      [
        { type: 'message', sessionId: 'cb-roles', role: 'system', content: 'system prompt' },
        { type: 'message', sessionId: 'cb-roles', role: 'user', content: 'hello' },
        { type: 'message', sessionId: 'cb-roles', role: 'tool', content: 'tool result' },
        { type: 'message', sessionId: 'cb-roles', content: 'missing role' },
        { type: 'message', sessionId: 'cb-roles', role: 'assistant', content: 'hi there' }
      ]
        .map((row) => JSON.stringify(row))
        .join('\n')
    )
    const session = await parseCodebuddySessionFile(file)
    expect(session?.messageCount).toBe(2)
  })
})
