import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, it, expect } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { writeOpenCodeSqliteDatabase } from '../scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture'
import { readSqliteConversationMarkdown } from './sqlite-conversation-markdown'
import { readSessionConversationMarkdown } from './session-conversation-markdown'
import { writeCodexHistoryFixture } from '../../native-chat/agent-session-journal/history-import/codex-history-test-fixture'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function transcript(records: unknown[]) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-conversation-markdown-'))
  directories.push(dir)
  const filePath = join(dir, 'example.jsonl')
  await writeFile(filePath, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
  return filePath
}

it('exports only visible OpenCode parts before a saved undo boundary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-markdown-sqlite-'))
  directories.push(dir)
  const dbPath = join(dir, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [
    {
      id: 'session',
      turns: [
        { role: 'user', parts: ['first'] },
        {
          role: 'assistant',
          parts: [{ type: 'reasoning', text: 'internal' }, '    code  ', 'discard me']
        },
        { role: 'user', parts: ['abandoned'] }
      ]
    }
  ])
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(
      `UPDATE session SET revert = (SELECT json_object('messageID',message_id,'partID',id) FROM part WHERE json_extract(data,'$.text') = 'discard me')`
    )
  } finally {
    db.close()
  }
  expect(
    readSqliteConversationMarkdown({ dbPath, sessionId: 'session', platform: process.platform })
  ).toBe('## User\n\nfirst\n\n## Assistant\n\n    code  ')
})

it('reads Gemini message bodies beyond the search capture limit', async () => {
  const text = '    line  \n'.repeat(30_000)
  const filePath = await transcript([
    { sessionId: 'example' },
    { type: 'user', content: 'question' },
    { type: 'gemini', content: [{ text }] }
  ])
  expect(await readSessionConversationMarkdown({ agent: 'gemini', filePath })).toBe(
    `## User\n\nquestion\n\n## Assistant\n\n${text}`
  )
})

it('follows Claude parent UUIDs through compaction and ignores a later sidechain', async () => {
  const row = (uuid: string, parentUuid: string | null, role: string, content: string) => ({
    type: role,
    uuid,
    parentUuid,
    message: { role, content }
  })
  const filePath = await transcript([
    row('q', null, 'user', 'question'),
    row('a0', 'q', 'assistant', 'abandoned'),
    row('a1', 'q', 'assistant', 'replacement'),
    {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'c',
      parentUuid: null,
      logicalParentUuid: 'a1'
    },
    { ...row('summary', 'c', 'user', 'internal summary'), isCompactSummary: true },
    row('q2', 'summary', 'user', 'follow up'),
    { ...row('child', 'q2', 'assistant', 'side task'), isSidechain: true }
  ])
  expect(await readSessionConversationMarkdown({ agent: 'claude', filePath })).toBe(
    '## User\n\nquestion\n\n## Assistant\n\nreplacement\n\n## User\n\nfollow up'
  )
})

it('exports a paginated Codex fork with the inherited prefix and excludes subsequent parent turns', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-markdown-fork-'))
  directories.push(root)
  const parent = await writeCodexHistoryFixture(root, '01a17c7f-6f58-7a73-b87a-a8702ff2da17', [
    'before'
  ])
  const child = await writeCodexHistoryFixture(
    root,
    '01a17c81-30d1-72f0-b84e-002ddfe6fd47',
    ['new'],
    parent.position
  )
  await appendFile(
    parent.filePath,
    `${JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'abandoned' }] }
      }
    })}\n`
  )
  expect(
    await readSessionConversationMarkdown({ agent: 'codex', filePath: child.filePath }, [root])
  ).toBe(
    '## User\n\nbefore\n\n## Assistant\n\nbefore answer\n\n## User\n\nnew\n\n## Assistant\n\nnew answer'
  )
})

it('removes rolled-back Codex turns and keeps one copy of a message recorded on both channels', async () => {
  const event = (type: string, data: Record<string, unknown> = {}) => ({
    type: 'event_msg',
    payload: { type, ...data }
  })
  const filePath = await transcript([
    { type: 'session_meta', payload: { id: 'example' } },
    event('task_started'),
    {
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'first' }] }
    },
    event('user_message', { message: 'first' }),
    event('agent_message', { message: 'one' }),
    event('task_started'),
    event('user_message', { message: 'abandoned' }),
    event('agent_message', { message: 'wrong' }),
    event('thread_rolled_back', { num_turns: 1 }),
    event('task_started'),
    event('user_message', { message: 'edited' }),
    event('agent_message', { message: '    code  ' })
  ])
  expect(await readSessionConversationMarkdown({ agent: 'codex', filePath })).toBe(
    '## User\n\nfirst\n\n## Assistant\n\none\n\n## User\n\nedited\n\n## Assistant\n\n    code  '
  )
})

it('refuses an incomplete final OMP record instead of exporting a stale leaf', async () => {
  const filePath = await transcript([{ type: 'session', version: 3, id: 'example' }])
  await appendFile(filePath, '{"type":"message","id":"new-leaf"')
  await expect(readSessionConversationMarkdown({ agent: 'omp', filePath })).rejects.toThrow(
    'unavailable'
  )
})

it('exports v1 Pi messages preceding a legacy compaction checkpoint', async () => {
  const filePath = await transcript([
    { type: 'session', id: 'example', version: 1 },
    { type: 'message', message: { role: 'user', content: 'first' } },
    { type: 'message', message: { role: 'assistant', content: 'answer' } },
    { type: 'compaction', firstKeptEntryIndex: 2, summary: 'model summary' },
    { type: 'message', message: { role: 'user', content: 'next' } }
  ])
  expect(await readSessionConversationMarkdown({ agent: 'pi', filePath })).toBe(
    '## User\n\nfirst\n\n## Assistant\n\nanswer\n\n## User\n\nnext'
  )
})

it('exports the saved OMP leaf through compaction, preserving Markdown and excluding abandoned replies', async () => {
  const message = (id: string, parentId: string | null, role: string, text: string) => ({
    type: 'message',
    id,
    parentId,
    message: { role, content: [{ type: 'text', text }] }
  })
  const filePath = await transcript([
    { type: 'title', v: 1, title: 'Fixture' },
    { type: 'session', version: 3, id: 'example', cwd: '/project' },
    message('u', null, 'user', 'first'),
    message('abandoned', 'u', 'assistant', 'wrong answer'),
    message('a', 'u', 'assistant', '    indented  \n\n```js\nfoo()\n```'),
    { type: 'compaction', id: 'c', parentId: 'a', firstKeptEntryId: 'a', summary: 'summary' },
    {
      type: 'message',
      id: 'thinking',
      parentId: 'c',
      message: {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'internal' }]
      }
    },
    message('u2', 'thinking', 'user', 'follow up')
  ])
  expect(
    await readSessionConversationMarkdown({ agent: 'omp', filePath, sessionId: 'example' })
  ).toBe(
    '## User\n\nfirst\n\n## Assistant\n\n    indented  \n\n```js\nfoo()\n```\n\n## User\n\nfollow up'
  )
})
