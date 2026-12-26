import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseOpenCodeSqliteCaptureValue } from '../opencode/reader-transport/session-scanner-opencode-sqlite-worker-response'
import { handleOpenCodeSqliteRequest } from '../opencode/reader-transport/session-scanner-opencode-sqlite-dispatch'
import { openDevinSessionsFixture } from './session-scanner-devin-sqlite.test-fixture'
import {
  captureDevinSqliteSession,
  listDevinSqliteSessions,
  parseDevinSqliteSession
} from './session-scanner-devin-sqlite'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'

vi.mock('../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client', async () => {
  const { OpenCodeSqliteWorkerClient } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
  const { handleOpenCodeSqliteRequest } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new OpenCodeSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
  })
  return { getNativeOpenCodeSqliteClient: async () => client }
})

let root: string
let dbPath: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-devin-store-'))
  dbPath = join(root, 'sessions.db')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const openFixture = () => openDevinSessionsFixture(dbPath)

it('lists visible WAL sessions and captures only genuine turns on their main chain', async () => {
  const writer = openFixture()
  const cwd = join(root, 'project')
  try {
    const insert = writer.prepare(`INSERT INTO sessions
      (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, main_chain_id, hidden)
      VALUES (?, ?, 'cloud', 'devin-model', 'smart', 1767225600, 1767225660, 'WAL conversation', ?, ?)`)
    insert.run('visible', cwd, 3, 0)
    insert.run('hidden', cwd, 3, 1)
    const node = writer.prepare(`INSERT INTO message_nodes
      (session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, 1767225620)`)
    node.run(
      'visible',
      0,
      null,
      JSON.stringify({ role: 'user', content: 'First prompt', metadata: { is_user_input: true } })
    )
    node.run('visible', 1, 0, JSON.stringify({ role: 'user', content: 'Generated context' }))
    node.run(
      'visible',
      2,
      1,
      JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: 'First answer' }] })
    )
    node.run(
      'visible',
      3,
      2,
      JSON.stringify({ role: 'user', content: 'Follow-up', metadata: { is_user_input: true } })
    )
    node.run('visible', 4, 0, JSON.stringify({ role: 'assistant', content: 'Inactive branch' }))
    node.run('hidden', 3, null, JSON.stringify({ role: 'assistant', content: 'Hidden session' }))

    const issues: AiVaultScanIssue[] = []
    const list = () => listDevinSqliteSessions({ dbPaths: [dbPath], limit: Infinity, issues })
    const first = await list()
    expect(first.map((candidate) => candidate.file.path)).toEqual([`${dbPath}#visible`])
    expect(first[0]?.file.sizeBytes).toBeUndefined()
    expect(first[0]?.file.revision).toBeTypeOf('number')
    expect(issues).toEqual([])
    expect(existsSync(`${dbPath}-wal`)).toBe(true)
    const read = (sessionId: string) =>
      captureDevinSqliteSession({ dbPath, sessionId, platform: process.platform })
    expect(read('hidden')).toEqual({ session: null, messages: [] })
    const visible = read('visible')
    expect(visible.session).toMatchObject({
      title: 'WAL conversation',
      cwd,
      model: 'devin-model',
      messageCount: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z'
    })
    expect(visible.session?.resumeCommand).toContain('devin --resume')
    expect(visible.session?.previewMessages.map(({ text }) => text)).toEqual([
      'First prompt',
      'First answer',
      'Follow-up'
    ])
    expect(visible.messages.map(({ role, text }) => [role, text])).toEqual([
      ['user', 'First prompt'],
      ['assistant', 'First answer'],
      ['user', 'Follow-up']
    ])

    writer.exec("BEGIN IMMEDIATE; UPDATE sessions SET main_chain_id = 4 WHERE id = 'visible'")
    expect(read('visible').messages.map(({ text }) => text)).toEqual([
      'First prompt',
      'First answer',
      'Follow-up'
    ])
    writer.exec('COMMIT')
    const branched = (await list())[0]?.file
    expect(branched).toMatchObject({ mtimeMs: 1767225660000 })
    expect(branched?.sizeBytes).toBeUndefined()
    expect(branched?.revision).not.toBe(first[0]?.file.revision)
    expect(read('visible').messages.map(({ text }) => text)).toEqual([
      'First prompt',
      'Inactive branch'
    ])
    // Devin rewrites a node with INSERT OR REPLACE, never UPDATE. Same length, node_id and
    // created_at, so only the new rowid can reveal the change.
    writer
      .prepare(
        `INSERT OR REPLACE INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
         VALUES ('visible', 0, NULL, ?, 1767225620)`
      )
      .run(
        JSON.stringify({
          role: 'user',
          content: 'Edited text!',
          metadata: { is_user_input: true }
        })
      )
    const replaced = (await list())[0]?.file
    expect(read('visible').messages.map(({ text }) => text)).toEqual([
      'Edited text!',
      'Inactive branch'
    ])
    expect(replaced?.mtimeMs).toBe(branched?.mtimeMs)
    expect(replaced?.sizeBytes).toBeUndefined()
    expect(replaced?.revision).not.toBe(branched?.revision)
    node.run('hidden', 4, 3, JSON.stringify({ role: 'assistant', content: 'Unrelated WAL write' }))
    expect((await list())[0]?.file.revision).toBe(replaced?.revision)
  } finally {
    writer.close()
  }
})

it('keeps a bounded preview but does not publish a partial capture for an oversized chain', () => {
  const writer = openFixture()
  try {
    writer.exec(`INSERT INTO sessions
      (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, main_chain_id)
      VALUES ('long', '/project', 'cloud', 'devin', 'smart', 1767225600, 1767225660, 20001);
      WITH RECURSIVE chain(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM chain WHERE id < 20001)
      INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
      SELECT 'long', id, CASE WHEN id > 1 THEN id-1 END,
        json_object('role', 'assistant', 'content', 'Turn ' || id), 1767225620 FROM chain;`)
    const args = { dbPath, sessionId: 'long', platform: process.platform }
    const preview = parseDevinSqliteSession(args)
    expect(preview?.previewMessagesTruncated).toBe(true)
    expect(preview?.previewMessages.at(-1)?.text).toBe('Turn 20001')
    expect(parseOpenCodeSqliteCaptureValue(captureDevinSqliteSession(args))).toEqual({
      session: preview,
      incomplete: true,
      messages: []
    })
  } finally {
    writer.close()
  }
})

it('rejects incomplete Devin captures on reference-page reads instead of returning an empty page', async () => {
  const writer = openFixture()
  try {
    writer.exec(`INSERT INTO sessions
      (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, main_chain_id)
      VALUES
        ('long', '/project', 'cloud', 'devin', 'smart', 1767225600, 1767225660, 20001),
        ('short', '/project', 'cloud', 'devin', 'smart', 1767225600, 1767225660, 1);
      WITH RECURSIVE chain(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM chain WHERE id < 20001)
      INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
      SELECT 'long', id, CASE WHEN id > 1 THEN id-1 END,
        json_object('role', 'assistant', 'content', 'Turn ' || id), 1767225620 FROM chain;
      INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at)
      VALUES ('short', 1, NULL, json_object('role', 'assistant', 'content', 'Complete turn'), 1767225620);`)

    const referenceId = '12345678-1234-4234-8234-123456789abc'
    const reference = `orca-conversation://reference/${referenceId}?host=local`

    const incompleteResponse = await handleOpenCodeSqliteRequest({
      id: 1,
      kind: 'reference-page',
      agent: 'devin',
      dbPath,
      sessionId: 'long',
      platform: process.platform,
      referenceId,
      version: 'v1',
      request: { reference }
    })
    expect(incompleteResponse).toEqual({
      id: 1,
      ok: false,
      error: 'This conversation is too large to read completely from the source database.'
    })

    const completeResponse = await handleOpenCodeSqliteRequest({
      id: 2,
      kind: 'reference-page',
      agent: 'devin',
      dbPath,
      sessionId: 'short',
      platform: process.platform,
      referenceId,
      version: 'v1',
      request: { reference }
    })
    expect(completeResponse.ok).toBe(true)
    if (!completeResponse.ok) {
      throw new Error(completeResponse.error)
    }
    expect(completeResponse.value).toMatchObject({
      page: { messages: [{ text: 'Complete turn' }] }
    })
  } finally {
    writer.close()
  }
})
