import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseCodexSessionFile } from '../ai-vault/scanners/codex/session-scanner-codex-parser'
import { prepareLegacyTranscriptImport } from '../native-chat/agent-session-journal/history-import/journal-legacy-import'

test('TRAE canonical history retains equal user prompts without duplicating raw records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-trae-history-'))
  const path = join(directory, 'rollout-2026-12-08T18-45-42-session.jsonl')
  const timestamp = '2026-12-08T10:45:42.160Z'
  const record = (type: string, payload: unknown) => JSON.stringify({ timestamp, type, payload })
  try {
    await writeFile(
      path,
      [
        record('session_meta', {
          id: 'session',
          cwd: directory,
          source: 'acp',
          history_mode: 'paginated'
        }),
        record('response_item', {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Injected context' }]
        }),
        record('response_item', {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Repeat' }]
        }),
        record('event_msg', {
          type: 'item_completed',
          item: { type: 'UserMessage', id: 'one', content: [{ type: 'text', text: 'Repeat' }] }
        }),
        record('event_msg', {
          type: 'item_completed',
          item: { type: 'UserMessage', id: 'two', content: [{ type: 'text', text: 'Repeat' }] }
        }),
        record('event_msg', {
          type: 'item_completed',
          item: { type: 'AgentMessage', id: 'reply', content: [{ type: 'Text', text: 'Done' }] }
        })
      ].join('\n')
    )
    const session = await parseCodexSessionFile(
      { path, modifiedAt: timestamp, mtimeMs: Date.parse(timestamp) },
      'darwin',
      null,
      undefined,
      undefined,
      'trae'
    )
    expect(session).toMatchObject({
      agent: 'trae',
      sessionId: 'session',
      title: 'Repeat',
      messageCount: 3,
      lastUserPrompt: 'Repeat',
      previewMessages: [
        { role: 'user', text: 'Repeat' },
        { role: 'user', text: 'Repeat' },
        { role: 'assistant', text: 'Done' }
      ]
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('TRAE imports only its pinned store and requires a terminal latest turn for a fork tip', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-trae-import-'))
  const store = join(directory, 'sessions')
  const archive = join(directory, 'archived_sessions')
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const parentId = '22222222-2222-4222-8222-222222222222'
  const file = (id: string) => `rollout-2026-12-08T18-45-42-${id}.jsonl`
  const path = join(store, file(sessionId))
  const record = (ordinal: number, type: string, payload: unknown) =>
    `${JSON.stringify({ ordinal, timestamp: `2026-12-08T10:45:${42 + ordinal}.000Z`, type, payload })}\n`
  const metadata = (id: string) => ({
    id,
    cwd: directory,
    model_provider: 'trae',
    history_mode: 'paginated',
    source: 'acp'
  })
  const parent = record(0, 'session_meta', metadata(parentId))
  const history = [
    record(1, 'session_meta', {
      ...metadata(sessionId),
      history_base: {
        thread_id: parentId,
        end_ordinal_exclusive: 1,
        end_byte_offset: Buffer.byteLength(parent)
      }
    }),
    record(2, 'event_msg', { type: 'task_started', turn_id: 'latest' }),
    record(3, 'event_msg', {
      type: 'item_completed',
      turn_id: 'latest',
      item: { type: 'AgentMessage', id: 'reply', content: [{ type: 'Text', text: 'Partial' }] }
    })
  ].join('')
  const input = {
    agent: 'trae' as const,
    sessionId,
    options: {
      filePath: path,
      source: { providerSessionId: sessionId, workspaceCwd: directory, conversationStore: store }
    }
  }
  try {
    await mkdir(store)
    await mkdir(archive)
    await writeFile(join(archive, file(parentId)), parent)
    await writeFile(path, history)
    expect(await prepareLegacyTranscriptImport(input)).toMatchObject({ ok: false })
    await writeFile(join(store, file(parentId)), parent)
    const unfinished = await prepareLegacyTranscriptImport(input)
    expect(unfinished.ok).toBe(true)
    if (!unfinished.ok) {
      throw new Error(unfinished.error)
    }
    expect(unfinished.items.find((row) => row.body.kind === 'turn')?.body).toMatchObject({
      kind: 'turn',
      state: 'running'
    })
    expect(unfinished.forkTipItemIds).toEqual([])
    await writeFile(
      path,
      history + record(4, 'event_msg', { type: 'task_complete', turn_id: 'latest' })
    )
    const finished = await prepareLegacyTranscriptImport(input)
    expect(finished.ok).toBe(true)
    if (!finished.ok) {
      throw new Error(finished.error)
    }
    expect(finished.forkTipItemIds).toHaveLength(2)
    expect(finished.items.find((row) => row.body.kind === 'turn')?.body).toMatchObject({
      kind: 'turn',
      state: 'completed'
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('TRAE fork tip follows the latest turn when consecutive turns share one timestamp', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-trae-import-equal-ts-'))
  const store = join(directory, 'sessions')
  const sessionId = '33333333-3333-4333-8333-333333333333'
  const parentId = '44444444-4444-4444-8444-444444444444'
  const file = (id: string) => `rollout-2026-12-08T18-45-42-${id}.jsonl`
  const path = join(store, file(sessionId))
  const timestamp = '2026-12-08T10:45:42.000Z'
  const record = (ordinal: number, type: string, payload: unknown) =>
    `${JSON.stringify({ ordinal, timestamp, type, payload })}\n`
  const metadata = (id: string) => ({
    id,
    cwd: directory,
    model_provider: 'trae',
    history_mode: 'paginated',
    source: 'acp'
  })
  const parent = record(0, 'session_meta', metadata(parentId))
  const history = [
    record(1, 'session_meta', {
      ...metadata(sessionId),
      history_base: {
        thread_id: parentId,
        end_ordinal_exclusive: 1,
        end_byte_offset: Buffer.byteLength(parent)
      }
    }),
    record(2, 'event_msg', { type: 'task_started', turn_id: 'first' }),
    record(3, 'event_msg', {
      type: 'item_completed',
      turn_id: 'first',
      item: { type: 'AgentMessage', id: 'stale', content: [{ type: 'Text', text: 'Stale' }] }
    }),
    record(4, 'event_msg', { type: 'task_started', turn_id: 'second' }),
    record(5, 'event_msg', {
      type: 'item_completed',
      turn_id: 'second',
      item: { type: 'AgentMessage', id: 'reply', content: [{ type: 'Text', text: 'Done' }] }
    }),
    record(6, 'event_msg', { type: 'task_complete', turn_id: 'second' })
  ].join('')
  const input = {
    agent: 'trae' as const,
    sessionId,
    options: {
      filePath: path,
      source: { providerSessionId: sessionId, workspaceCwd: directory, conversationStore: store }
    }
  }
  try {
    await mkdir(store)
    await writeFile(join(store, file(parentId)), parent)
    await writeFile(path, history)
    const imported = await prepareLegacyTranscriptImport(input)
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      throw new Error(imported.error)
    }
    expect(
      imported.items.filter((row) => row.body.kind === 'turn').map((row) => row.body.state)
    ).toEqual(['running', 'completed'])
    expect(imported.forkTipItemIds).toHaveLength(2)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
