import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { buildWindowsDispatchBriefPointer } from '#shared/orchestration/workers/dispatch-brief-pointer'
import { parseAntigravitySessionFile } from '../scanners/antigravity/session-scanner-antigravity-parser'
import { parseCodebuddySessionFile } from '../scanners/codebuddy/session-scanner-codebuddy-parser'
import { parseCopilotSessionFile } from '../scanners/copilot/session-scanner-copilot-parser'
import { parseCursorSessionFile } from '../scanners/cursor/session-scanner-cursor-parser'
import { parseGeminiSessionFile } from '../scanners/gemini/session-scanner-gemini-parsers'
import { parseHermesSqliteSession } from '../scanners/hermes/session-scanner-hermes-sqlite'
import { parseKiroV3SessionFile } from '../scanners/kiro/session-scanner-kiro-v3-parser'
import { parseOpenCodeSessionFile } from '../scanners/opencode/session-scanner-opencode-parser'
import { parseOpenCodeSqliteSession } from '../scanners/opencode/sqlite/session-scanner-opencode-sqlite'
import { parseOpenCode2SqliteSession } from '../scanners/opencode2/session-scanner-opencode2-sqlite'
import { parseMessageGraphSessionFile } from '../scanners/session-scanner-graph-parsers'
import type { FileWithMtime } from '../session-scanner-types'

const PREAMBLE_PROMPT = [
  'You are working inside Orca, a multi-agent IDE.',
  'Your task ID is: task-42',
  '=== TASK ===',
  'Fix sidebar crash when closing a split pane'
].join('\n')

const POINTER_PROMPT = buildWindowsDispatchBriefPointer('ctx_worker_99')

let tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-worker-origin-'))
  tempRoots.push(dir)
  return dir
}

async function fileWithMtime(path: string): Promise<FileWithMtime> {
  const info = await stat(path)
  return {
    path,
    mtimeMs: info.mtimeMs,
    modifiedAt: info.mtime.toISOString(),
    sizeBytes: info.size
  }
}

describe('Orca worker session origin and task titles across scanners', () => {
  it('uses the task body or dispatch ID as the title for Antigravity, Cursor, Copilot, Gemini, Pi/OMP, CodeBuddy and Kiro V3 workers', async () => {
    const root = await makeTempDir()

    // Antigravity (preamble prompt)
    const agyDir = join(
      root,
      'brain',
      '11111111-1111-4111-8111-111111111111',
      '.system_generated',
      'logs'
    )
    await mkdir(agyDir, { recursive: true })
    const agyPath = join(agyDir, 'transcript.jsonl')
    await writeFile(
      agyPath,
      [
        JSON.stringify({
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: `<USER_REQUEST>${PREAMBLE_PROMPT}</USER_REQUEST>`,
          created_at: '2026-12-27T01:00:00.000Z'
        }),
        JSON.stringify({
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'Done fixing the crash.',
          created_at: '2026-12-27T01:01:00.000Z'
        })
      ].join('\n')
    )
    const agySession = await parseAntigravitySessionFile(await fileWithMtime(agyPath))
    expect(agySession?.subagentSource).toBe('orca')
    expect(agySession?.title).toBe('Fix sidebar crash when closing a split pane')

    // Antigravity (brief pointer)
    const agyPtrDir = join(
      root,
      'brain',
      '22222222-2222-4222-8222-222222222222',
      '.system_generated',
      'logs'
    )
    await mkdir(agyPtrDir, { recursive: true })
    const agyPtrPath = join(agyPtrDir, 'transcript.jsonl')
    await writeFile(
      agyPtrPath,
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>${POINTER_PROMPT}</USER_REQUEST>`,
        created_at: '2026-12-27T01:00:00.000Z'
      })
    )
    const agyPtrSession = await parseAntigravitySessionFile(await fileWithMtime(agyPtrPath))
    expect(agyPtrSession?.subagentSource).toBe('orca')
    expect(agyPtrSession?.title).toBe('ctx_worker_99')

    // Cursor
    const cursorPath = join(root, 'cursor-worker.jsonl')
    await writeFile(
      cursorPath,
      [
        JSON.stringify({
          role: 'user',
          content: PREAMBLE_PROMPT,
          timestamp: '2026-12-27T01:00:00.000Z'
        }),
        JSON.stringify({
          role: 'assistant',
          content: 'Fixed.',
          timestamp: '2026-12-27T01:01:00.000Z'
        })
      ].join('\n')
    )
    const cursorSession = await parseCursorSessionFile(await fileWithMtime(cursorPath))
    expect(cursorSession?.subagentSource).toBe('orca')
    expect(cursorSession?.title).toBe('Fix sidebar crash when closing a split pane')

    // Copilot
    const copilotPath = join(root, 'copilot-worker.jsonl')
    await writeFile(
      copilotPath,
      [
        JSON.stringify({
          type: 'session.start',
          timestamp: '2026-12-27T01:00:00.000Z',
          data: { sessionId: 'copilot-1', context: { cwd: '/repo' } }
        }),
        JSON.stringify({
          type: 'user.message',
          timestamp: '2026-12-27T01:00:01.000Z',
          data: { content: PREAMBLE_PROMPT }
        })
      ].join('\n')
    )
    const copilotSession = await parseCopilotSessionFile(await fileWithMtime(copilotPath))
    expect(copilotSession?.subagentSource).toBe('orca')
    expect(copilotSession?.title).toBe('Fix sidebar crash when closing a split pane')

    // Gemini JSONL
    const geminiPath = join(root, 'gemini-worker.jsonl')
    await writeFile(
      geminiPath,
      [
        JSON.stringify({ sessionId: 'gemini-1', startTime: '2026-12-27T01:00:00.000Z' }),
        JSON.stringify({
          id: 'u1',
          type: 'user',
          content: [{ text: PREAMBLE_PROMPT }],
          timestamp: '2026-12-27T01:00:01.000Z'
        })
      ].join('\n')
    )
    const geminiSession = await parseGeminiSessionFile(await fileWithMtime(geminiPath))
    expect(geminiSession?.subagentSource).toBe('orca')
    expect(geminiSession?.title).toBe('Fix sidebar crash when closing a split pane')

    // Pi (unnamed uses task fallback; named keeps persisted session_info title)
    const piPath = join(root, 'pi-worker.jsonl')
    await writeFile(
      piPath,
      [
        JSON.stringify({
          type: 'session',
          id: 'pi-1',
          cwd: '/repo',
          timestamp: '2026-12-27T01:00:00.000Z'
        }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-27T01:00:01.000Z',
          message: { role: 'user', content: PREAMBLE_PROMPT }
        })
      ].join('\n')
    )
    const piSession = await parseMessageGraphSessionFile('pi', await fileWithMtime(piPath))
    expect(piSession?.subagentSource).toBe('orca')
    expect(piSession?.title).toBe('Fix sidebar crash when closing a split pane')

    const piNamedPath = join(root, 'pi-named.jsonl')
    await writeFile(
      piNamedPath,
      [
        JSON.stringify({
          type: 'session',
          id: 'pi-2',
          cwd: '/repo',
          timestamp: '2026-12-27T01:00:00.000Z'
        }),
        JSON.stringify({
          type: 'message',
          timestamp: '2026-12-27T01:00:01.000Z',
          message: { role: 'user', content: PREAMBLE_PROMPT }
        }),
        JSON.stringify({
          type: 'session_info',
          name: 'Renamed Pi worker',
          timestamp: '2026-12-27T01:02:00.000Z'
        })
      ].join('\n')
    )
    const piNamedSession = await parseMessageGraphSessionFile(
      'pi',
      await fileWithMtime(piNamedPath)
    )
    expect(piNamedSession?.subagentSource).toBe('orca')
    expect(piNamedSession?.title).toBe('Renamed Pi worker')

    // CodeBuddy (unnamed uses task fallback; ai-title still wins)
    const cbPath = join(root, 'codebuddy-worker.jsonl')
    await writeFile(
      cbPath,
      JSON.stringify({
        type: 'message',
        sessionId: 'cb-1',
        role: 'user',
        content: PREAMBLE_PROMPT,
        timestamp: '2026-12-27T01:00:00.000Z'
      })
    )
    const cbSession = await parseCodebuddySessionFile(await fileWithMtime(cbPath))
    expect(cbSession?.subagentSource).toBe('orca')
    expect(cbSession?.title).toBe('Fix sidebar crash when closing a split pane')

    const cbNamedPath = join(root, 'codebuddy-named.jsonl')
    await writeFile(
      cbNamedPath,
      [
        JSON.stringify({
          type: 'message',
          sessionId: 'cb-2',
          role: 'user',
          content: PREAMBLE_PROMPT,
          timestamp: '2026-12-27T01:00:00.000Z'
        }),
        JSON.stringify({
          type: 'ai-title',
          sessionId: 'cb-2',
          aiTitle: 'Generated CodeBuddy Title',
          timestamp: '2026-12-27T01:01:00.000Z'
        })
      ].join('\n')
    )
    const cbNamedSession = await parseCodebuddySessionFile(await fileWithMtime(cbNamedPath))
    expect(cbNamedSession?.subagentSource).toBe('orca')
    expect(cbNamedSession?.title).toBe('Generated CodeBuddy Title')

    // Kiro V3 (untitled uses task fallback; explicit manifest title wins)
    const kiroDir = join(root, 'ws-hash', 'sess_11111111-1111-4111-8111-111111111111')
    await mkdir(kiroDir, { recursive: true })
    const kiroManifest = join(kiroDir, 'session.json')
    await writeFile(
      kiroManifest,
      JSON.stringify({ workspacePaths: ['/repo'], createdAt: '2026-12-27T01:00:00.000Z' })
    )
    await writeFile(
      join(kiroDir, 'messages.jsonl'),
      JSON.stringify({
        timestamp: '2026-12-27T01:00:01.000Z',
        payload: { type: 'user', content: PREAMBLE_PROMPT }
      })
    )
    const kiroSession = await parseKiroV3SessionFile(await fileWithMtime(kiroManifest))
    expect(kiroSession?.subagentSource).toBe('orca')
    expect(kiroSession?.title).toBe('Fix sidebar crash when closing a split pane')
  })

  it('identifies OpenCode SQLite Orca workers across short and long sessions and preserves custom titles', async () => {
    const root = await makeTempDir()
    const dbPath = join(root, 'opencode.db')
    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        title TEXT,
        directory TEXT,
        time_created INTEGER,
        time_updated INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `)
    // Short untitled worker session
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)').run(
      'oc-short',
      '',
      '/repo',
      1000,
      2000
    )
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'm1',
      'oc-short',
      1000,
      JSON.stringify({ role: 'user' })
    )
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
      'p1',
      'm1',
      1000,
      JSON.stringify({ type: 'text', text: PREAMBLE_PROMPT })
    )
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'm2',
      'oc-short',
      2000,
      JSON.stringify({ role: 'assistant' })
    )
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
      'p2',
      'm2',
      2000,
      JSON.stringify({ type: 'text', text: 'Done.' })
    )

    // Long worker session (>5 text parts so opening prompt is outside preview window) with custom title
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)').run(
      'oc-long',
      'Custom OpenCode Title',
      '/repo',
      1000,
      9000
    )
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'lm0',
      'oc-long',
      1000,
      JSON.stringify({ role: 'user' })
    )
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
      'lp0',
      'lm0',
      1000,
      JSON.stringify({ type: 'text', text: POINTER_PROMPT })
    )
    for (let i = 1; i <= 7; i++) {
      const role = i % 2 === 1 ? 'assistant' : 'user'
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
        `lm${i}`,
        'oc-long',
        1000 + i * 1000,
        JSON.stringify({ role })
      )
      db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
        `lp${i}`,
        `lm${i}`,
        1000 + i * 1000,
        JSON.stringify({ type: 'text', text: `Turn ${i}` })
      )
    }

    // Regular non-worker session
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?)').run(
      'oc-main',
      'Normal chat',
      '/repo',
      1000,
      2000
    )
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'mm1',
      'oc-main',
      1000,
      JSON.stringify({ role: 'user' })
    )
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
      'mp1',
      'mm1',
      1000,
      JSON.stringify({ type: 'text', text: 'Explain this file' })
    )
    db.close()

    const shortSession = await parseOpenCodeSqliteSession({
      dbPath,
      sessionId: 'oc-short',
      platform: 'linux'
    })
    expect(shortSession?.subagentSource).toBe('orca')
    expect(shortSession?.title).toBe('Fix sidebar crash when closing a split pane')

    const longSession = await parseOpenCodeSqliteSession({
      dbPath,
      sessionId: 'oc-long',
      platform: 'linux'
    })
    expect(longSession?.subagentSource).toBe('orca')
    expect(longSession?.title).toBe('Custom OpenCode Title')

    const mainSession = await parseOpenCodeSqliteSession({
      dbPath,
      sessionId: 'oc-main',
      platform: 'linux'
    })
    expect(mainSession?.subagentSource).toBeUndefined()
    expect(mainSession?.title).toBe('Normal chat')
  })

  it('identifies OpenCode 2 SQLite Orca workers across short and long sessions', async () => {
    const root = await makeTempDir()
    const dbPath = join(root, 'opencode2.db')
    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        title TEXT,
        directory TEXT,
        time_created INTEGER,
        time_updated INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        seq INTEGER NOT NULL
      );
    `)
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run(
      'oc2-short',
      '',
      '/repo',
      1000,
      2000
    )
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run(
      'm1',
      'oc2-short',
      'user',
      JSON.stringify({ content: [{ type: 'text', text: PREAMBLE_PROMPT }] }),
      1000,
      1
    )
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run(
      'm2',
      'oc2-short',
      'assistant',
      JSON.stringify({ content: [{ type: 'text', text: 'Done.' }] }),
      2000,
      2
    )

    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run(
      'oc2-long',
      'Named v2',
      '/repo',
      1000,
      9000
    )
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run(
      'lm0',
      'oc2-long',
      'user',
      JSON.stringify({ content: [{ type: 'text', text: POINTER_PROMPT }] }),
      1000,
      0
    )
    for (let i = 1; i <= 7; i++) {
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run(
        `lm${i}`,
        'oc2-long',
        i % 2 === 1 ? 'assistant' : 'user',
        JSON.stringify({ content: [{ type: 'text', text: `Turn ${i}` }] }),
        1000 + i * 1000,
        i
      )
    }
    db.close()

    const shortSession = await parseOpenCode2SqliteSession({
      dbPath,
      sessionId: 'oc2-short',
      platform: 'linux'
    })
    expect(shortSession?.subagentSource).toBe('orca')
    expect(shortSession?.title).toBe('Fix sidebar crash when closing a split pane')

    const longSession = await parseOpenCode2SqliteSession({
      dbPath,
      sessionId: 'oc2-long',
      platform: 'linux'
    })
    expect(longSession?.subagentSource).toBe('orca')
    expect(longSession?.title).toBe('Named v2')
  })

  it('identifies OpenCode JSON Orca workers for both inline and multi-turn part-stored sessions', async () => {
    const root = await makeTempDir()
    const storageRoot = join(root, 'storage')
    await mkdir(join(storageRoot, 'session', 'proj-1'), { recursive: true })
    await mkdir(join(storageRoot, 'message', 'ocj-inline'), { recursive: true })
    await mkdir(join(storageRoot, 'message', 'ocj-parts'), { recursive: true })

    // Inline message session
    const inlineSessionPath = join(storageRoot, 'session', 'proj-1', 'ocj-inline.json')
    await writeFile(
      inlineSessionPath,
      JSON.stringify({
        id: 'ocj-inline',
        directory: '/repo',
        time: { created: 1000, updated: 2000 }
      })
    )
    await writeFile(
      join(storageRoot, 'message', 'ocj-inline', '001.json'),
      JSON.stringify({ role: 'user', content: PREAMBLE_PROMPT, time: { created: 1000 } })
    )
    await writeFile(
      join(storageRoot, 'message', 'ocj-inline', '002.json'),
      JSON.stringify({ role: 'assistant', content: 'Fixed.', time: { created: 2000 } })
    )

    const inlineSession = await parseOpenCodeSessionFile(await fileWithMtime(inlineSessionPath))
    expect(inlineSession?.subagentSource).toBe('orca')
    expect(inlineSession?.title).toBe('Fix sidebar crash when closing a split pane')

    // Multi-turn part-stored session (>5 messages so opening prompt is outside preview tail)
    const partsSessionPath = join(storageRoot, 'session', 'proj-1', 'ocj-parts.json')
    await writeFile(
      partsSessionPath,
      JSON.stringify({
        id: 'ocj-parts',
        directory: '/repo',
        time: { created: 1000, updated: 9000 }
      })
    )
    await writeFile(
      join(storageRoot, 'message', 'ocj-parts', '000.json'),
      JSON.stringify({ role: 'user', time: { created: 1000 } })
    )
    await mkdir(join(storageRoot, 'part', '000'), { recursive: true })
    await writeFile(
      join(storageRoot, 'part', '000', 'p0.json'),
      JSON.stringify({ type: 'text', text: POINTER_PROMPT })
    )
    for (let i = 1; i <= 7; i++) {
      const key = String(i).padStart(3, '0')
      await writeFile(
        join(storageRoot, 'message', 'ocj-parts', `${key}.json`),
        JSON.stringify({
          role: i % 2 === 1 ? 'assistant' : 'user',
          time: { created: 1000 + i * 1000 }
        })
      )
      await mkdir(join(storageRoot, 'part', key), { recursive: true })
      await writeFile(
        join(storageRoot, 'part', key, 'p0.json'),
        JSON.stringify({ type: 'text', text: `Turn ${i}` })
      )
    }

    const partsSession = await parseOpenCodeSessionFile(await fileWithMtime(partsSessionPath))
    expect(partsSession?.subagentSource).toBe('orca')
    expect(partsSession?.title).toBe('ctx_worker_99')
  })

  it('identifies Hermes SQLite Orca workers across short and long sessions', async () => {
    const root = await makeTempDir()
    const dbPath = join(root, 'state.db')
    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        parent_session_id TEXT,
        started_at REAL NOT NULL,
        source TEXT,
        model TEXT,
        cwd TEXT,
        title TEXT,
        last_activity_at REAL,
        hidden INTEGER DEFAULT 0,
        archived INTEGER DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT,
        timestamp REAL NOT NULL
      );
    `)
    // Short untitled worker session
    db.prepare(
      'INSERT INTO sessions (id, started_at, source, model, cwd, title, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('h-short', 1700000000, 'cli', 'hermes-1', '/repo', null, 1700000010)
    db.prepare(
      'INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)'
    ).run('h-short', 'user', PREAMBLE_PROMPT, 1700000001)
    db.prepare(
      'INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)'
    ).run('h-short', 'assistant', 'Done.', 1700000010)

    // Long titled worker session (>12 turns so opening prompt is outside preview tail)
    db.prepare(
      'INSERT INTO sessions (id, started_at, source, model, cwd, title, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('h-long', 1700000000, 'cli', 'hermes-1', '/repo', 'Custom Hermes Title', 1700000200)
    db.prepare(
      'INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)'
    ).run('h-long', 'user', POINTER_PROMPT, 1700000001)
    for (let i = 1; i <= 14; i++) {
      db.prepare(
        'INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)'
      ).run('h-long', i % 2 === 1 ? 'assistant' : 'user', `Turn ${i}`, 1700000001 + i)
    }
    db.close()

    const shortSession = parseHermesSqliteSession({
      dbPath,
      sessionId: 'h-short',
      platform: 'linux'
    })
    expect(shortSession?.subagentSource).toBe('orca')
    expect(shortSession?.title).toBe('Fix sidebar crash when closing a split pane')

    const longSession = parseHermesSqliteSession({
      dbPath,
      sessionId: 'h-long',
      platform: 'linux'
    })
    expect(longSession?.subagentSource).toBe('orca')
    expect(longSession?.title).toBe('Custom Hermes Title')
  })

  it('does not tag a regular session as an Orca worker when a later user message quotes a dispatch prompt', async () => {
    const root = await makeTempDir()
    const cursorPath = join(root, 'regular-quoting-dispatch.jsonl')
    await writeFile(
      cursorPath,
      [
        JSON.stringify({
          role: 'user',
          content: 'Why did this prompt look strange?',
          timestamp: '2026-12-27T01:00:00.000Z'
        }),
        JSON.stringify({
          role: 'assistant',
          content: 'Paste it here.',
          timestamp: '2026-12-27T01:00:30.000Z'
        }),
        JSON.stringify({
          role: 'user',
          content: PREAMBLE_PROMPT,
          timestamp: '2026-12-27T01:01:00.000Z'
        })
      ].join('\n')
    )
    const session = await parseCursorSessionFile(await fileWithMtime(cursorPath))
    expect(session?.subagentSource).toBeUndefined()
    expect(session?.title).toBe('Why did this prompt look strange?')
  })
})
