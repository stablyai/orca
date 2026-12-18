import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { openDevinSessionsFixture } from './scanners/devin/session-scanner-devin-sqlite.test-fixture'
import { writeOpenCodeSqliteDatabase } from './scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture'
import { readConversationTranscript } from './conversation-transcript-reader'

// Snapshot clean ALS outside withFullTranscriptText so the in-process mock faithfully models a worker boundary.
const outsideCallerAls = AsyncLocalStorage.snapshot()

vi.mock(
  './scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('./scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('./scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker((request: Parameters<typeof handleOpenCodeSqliteRequest>[0]) =>
        outsideCallerAls(() => handleOpenCodeSqliteRequest(request))
      ).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createHermesStore(sessionId: string, messages: { role: string; text: string }[]) {
  const root = await mkdtemp(join(tmpdir(), 'orca-hermes-ref-'))
  roots.push(root)
  const dbPath = join(root, 'state.db')
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        parent_session_id TEXT,
        started_at REAL NOT NULL,
        title TEXT,
        cwd TEXT,
        model TEXT,
        last_activity_at REAL
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp REAL NOT NULL
      );
    `)
    db.prepare(
      `INSERT INTO sessions (id, parent_session_id, started_at, title, cwd, model, last_activity_at)
       VALUES (?, NULL, 1767225600, 'Hermes work', ?, 'gpt-5', 1767225660)`
    ).run(sessionId, root)
    const insertMessage = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)`
    )
    messages.forEach((message, index) => {
      insertMessage.run(sessionId, message.role, message.text, 1767225610 + index)
    })
  } finally {
    db.close()
  }
  return { root, dbPath }
}

async function createDevinStore(
  sessionId: string,
  messages: { role: 'user' | 'assistant'; text: string }[]
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-devin-ref-'))
  roots.push(root)
  const dbPath = join(root, 'sessions.db')
  const db = openDevinSessionsFixture(dbPath)
  try {
    db.prepare(
      `INSERT INTO sessions
        (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, main_chain_id, hidden)
       VALUES (?, ?, 'cloud', 'devin-model', 'smart', 1767225600, 1767225660, 'Devin work', ?, 0)`
    ).run(sessionId, root, messages.length - 1)
    const insertNode = db.prepare(
      `INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    messages.forEach((message, index) => {
      insertNode.run(
        sessionId,
        index,
        index === 0 ? null : index - 1,
        JSON.stringify(
          message.role === 'user'
            ? { role: 'user', content: message.text, metadata: { is_user_input: true } }
            : { role: 'assistant', content: [{ type: 'text', text: message.text }] }
        ),
        1767225610 + index
      )
    })
  } finally {
    db.close()
  }
  return { root, dbPath }
}

async function transcript(agent: 'claude' | 'codex' | 'cursor', texts: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'orca-conversation-'))
  roots.push(root)
  const sessionId = '12345678-1234-4234-8234-123456789abc'
  const filePath = join(root, `${sessionId}.jsonl`)
  const lines =
    agent === 'codex'
      ? [
          { type: 'session_meta', payload: { id: sessionId, cwd: root } },
          ...texts.map((text, index) => ({
            type: 'response_item',
            payload: {
              type: 'message',
              role: index % 2 ? 'assistant' : 'user',
              content: [{ type: index % 2 ? 'output_text' : 'input_text', text }]
            }
          }))
        ]
      : texts.map((text, index) =>
          agent === 'cursor'
            ? { role: index % 2 ? 'assistant' : 'user', content: text }
            : {
                type: index % 2 ? 'assistant' : 'user',
                sessionId,
                uuid: `message-${index}`,
                message: {
                  role: index % 2 ? 'assistant' : 'user',
                  content: [{ type: 'text', text }]
                }
              }
        )
  await writeFile(filePath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  return {
    id: sessionId,
    source: { kind: 'transcript' as const, agent, sessionId, filePath },
    request: { reference: `orca-conversation://reference/${sessionId}?host=local` }
  }
}

describe('cross-agent source conversation reads', () => {
  it.each(['claude', 'codex', 'cursor'] as const)(
    'reads and searches %s original messages without an index',
    async (agent) => {
      const source = await transcript(agent, ['opening request', 'answer with TARGET', 'unrelated'])
      const result = await readConversationTranscript(source)
      expect(result.messages.map((message) => message.text)).toEqual([
        'opening request',
        'answer with TARGET',
        'unrelated'
      ])
      const found = await readConversationTranscript({
        ...source,
        request: { ...source.request, query: 'target' }
      })
      expect(found.messages.map((message) => message.text)).toEqual(['answer with TARGET'])
    }
  )

  it('reads a message larger than the list/index cap completely', async () => {
    const text = 'long message '.repeat(24000)
    const input = await transcript('cursor', [text])
    const output: string[] = []
    let cursor: string | undefined
    do {
      const page = await readConversationTranscript({
        ...input,
        request: { ...input.request, ...(cursor ? { cursor } : {}) }
      })
      output.push(...page.messages.map((message) => message.text))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(output.join('')).toBe(text)
  })

  it('refuses a source whose identity no longer matches', async () => {
    const input = await transcript('cursor', ['content'])
    await expect(
      readConversationTranscript({
        ...input,
        source: { ...input.source, sessionId: 'different-session' }
      })
    ).rejects.toThrow('no longer matches')
  })

  it('reads Hermes and Devin SQLite #sessionId references and preserves OpenCode and ZCode SQLite reads', async () => {
    const hermesId = 'hermes-session-1'
    const hermes = await createHermesStore(hermesId, [
      { role: 'user', text: 'Hermes question' },
      { role: 'assistant', text: 'Hermes answer' }
    ])
    const hermesPage = await readConversationTranscript({
      id: '12345678-1234-4234-8234-123456789ab1',
      source: {
        kind: 'transcript',
        agent: 'hermes',
        sessionId: hermesId,
        filePath: `${hermes.dbPath}#${hermesId}`
      },
      request: {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789ab1?host=local'
      }
    })
    expect(hermesPage.messages.map((message) => message.text)).toEqual([
      'Hermes question',
      'Hermes answer'
    ])

    const devinId = 'devin-session-1'
    const devin = await createDevinStore(devinId, [
      { role: 'user', text: 'Devin question' },
      { role: 'assistant', text: 'Devin answer' }
    ])
    const devinPage = await readConversationTranscript({
      id: '12345678-1234-4234-8234-123456789ab2',
      source: {
        kind: 'transcript',
        agent: 'devin',
        sessionId: devinId,
        filePath: `${devin.dbPath}#${devinId}`
      },
      request: {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789ab2?host=local'
      }
    })
    expect(devinPage.messages.map((message) => message.text)).toEqual([
      'Devin question',
      'Devin answer'
    ])

    const openCodeRoot = await mkdtemp(join(tmpdir(), 'orca-opencode-ref-'))
    roots.push(openCodeRoot)
    const openCodeDb = join(openCodeRoot, 'opencode.db')
    const zcodeDb = join(openCodeRoot, 'db.sqlite')
    writeOpenCodeSqliteDatabase(openCodeDb, [
      {
        id: 'oc-1',
        turns: [
          { role: 'user', parts: ['OpenCode prompt'] },
          { role: 'assistant', parts: ['OpenCode reply'] }
        ]
      }
    ])
    writeOpenCodeSqliteDatabase(zcodeDb, [
      {
        id: 'zc-1',
        turns: [
          { role: 'user', parts: ['ZCode prompt'] },
          { role: 'assistant', parts: ['ZCode reply'] }
        ]
      }
    ])
    const ocPage = await readConversationTranscript({
      id: '12345678-1234-4234-8234-123456789ab3',
      source: {
        kind: 'transcript',
        agent: 'opencode',
        sessionId: 'oc-1',
        filePath: `${openCodeDb}#oc-1`
      },
      request: {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789ab3?host=local'
      }
    })
    expect(ocPage.messages.map((message) => message.text)).toEqual([
      'OpenCode prompt',
      'OpenCode reply'
    ])
    const zcPage = await readConversationTranscript({
      id: '12345678-1234-4234-8234-123456789ab4',
      source: {
        kind: 'transcript',
        agent: 'zcode',
        sessionId: 'zc-1',
        filePath: `${zcodeDb}#zc-1`
      },
      request: {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789ab4?host=local'
      }
    })
    expect(zcPage.messages.map((message) => message.text)).toEqual(['ZCode prompt', 'ZCode reply'])
  })

  it('invalidates SQLite cursors when WAL commits occur without modifying the main database file', async () => {
    const devinId = 'devin-wal-session'
    const { dbPath } = await createDevinStore(devinId, [
      { role: 'user', text: 'Initial prompt' },
      { role: 'assistant', text: 'Initial answer' }
    ])
    const input = {
      id: '12345678-1234-4234-8234-123456789ab5',
      source: {
        kind: 'transcript' as const,
        agent: 'devin' as const,
        sessionId: devinId,
        filePath: `${dbPath}#${devinId}`
      },
      request: {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789ab5?host=local',
        limit: 1
      }
    }
    const writer = new SyncDatabase(dbPath)
    try {
      writer.pragma('journal_mode = WAL')
      writer.pragma('wal_autocheckpoint = 0')
      const firstPage = await readConversationTranscript(input)
      expect(firstPage.nextCursor).not.toBeNull()

      writer
        .prepare(
          `INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
           VALUES (?, 2, 1, ?, 1767225690)`
        )
        .run(
          devinId,
          JSON.stringify({
            role: 'user',
            content: 'WAL appended turn',
            metadata: { is_user_input: true }
          })
        )
      writer.prepare(`UPDATE sessions SET main_chain_id = 2 WHERE id = ?`).run(devinId)

      await expect(
        readConversationTranscript({
          ...input,
          request: { ...input.request, cursor: firstPage.nextCursor! }
        })
      ).rejects.toThrow('changed')

      const refreshed = await readConversationTranscript({
        ...input,
        request: { reference: input.request.reference }
      })
      expect(refreshed.messages.map((message) => message.text)).toContain('WAL appended turn')
    } finally {
      writer.close()
    }
  })

  it('preserves SQLite messages larger than 256 KiB across the SQLite worker boundary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-opencode-large-'))
    roots.push(root)
    const dbPath = join(root, 'opencode.db')
    const largeText = 'sqlite-long-'.repeat(25_000)
    expect(largeText.length).toBeGreaterThan(256 * 1024)
    writeOpenCodeSqliteDatabase(dbPath, [
      {
        id: 'oc-large',
        turns: [{ role: 'assistant', parts: [largeText] }]
      }
    ])
    const baseInput = {
      id: '12345678-1234-4234-8234-123456789ab6',
      source: {
        kind: 'transcript' as const,
        agent: 'opencode' as const,
        sessionId: 'oc-large',
        filePath: `${dbPath}#oc-large`
      },
      request: {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789ab6?host=local'
      }
    }
    const output: string[] = []
    let cursor: string | undefined
    do {
      const page = await readConversationTranscript({
        ...baseInput,
        request: { ...baseInput.request, ...(cursor ? { cursor } : {}) }
      })
      expect(page.warnings).toEqual([])
      output.push(...page.messages.map((message) => message.text))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(output.join('')).toBe(largeText)
  })
})
