import { appendFile, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { verifiedCodexHistorySources } from '../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readCodexMarkdownTurns } from './codex-markdown-turns'
import { readCodexConversationMarkdown } from './codex-conversation-markdown'
import { importedOpenCodeTail } from './imported-opencode-tail'
import { parseAgentSessionFile } from '../parsing/session-scanner-agent-parser'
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

it.each(['cursor', 'codebuddy', 'qoder', 'gemini'] as const)(
  'refuses a torn %s export while still listing the readable turn',
  async (agent) => {
    const filePath = await transcript([
      {
        type: agent === 'codebuddy' ? 'message' : 'user',
        role: 'user',
        content: 'question',
        message: { role: 'user', content: 'question' }
      }
    ])
    const read = () => readSessionConversationMarkdown({ agent, filePath })
    expect(await read()).toBe('## User\n\nquestion')
    await appendFile(filePath, '\n{"role":"assistant"')
    await expect(read()).rejects.toThrow('unavailable')
    const session = await parseAgentSessionFile(
      {
        agent,
        codexHome: null,
        file: { path: filePath, mtimeMs: 0, modifiedAt: new Date(0).toISOString() }
      },
      process.platform
    )
    expect(session?.previewMessages[0]?.text).toBe('question')
  }
)

it('uses OpenCode2 sequence order through a revert and refuses corrupt active messages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-markdown-opencode2-'))
  directories.push(dir)
  const dbPath = join(dir, 'opencode-next.db')
  const sessionId = 'opencode2-session'
  const read = () =>
    readSqliteConversationMarkdown({
      agent: 'opencode2',
      dbPath,
      sessionId,
      platform: process.platform
    })
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT,
        slug TEXT, directory TEXT, title TEXT, version TEXT, time_created INTEGER,
        time_updated INTEGER, time_archived INTEGER, revert TEXT);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
        time_created INTEGER, time_updated INTEGER, data TEXT);
      INSERT INTO session_v2 VALUES ('opencode2-session','proj-1',NULL,'slug','/tmp/opencode2',
        'OpenCode 2 title','0.0.0-next-1',1777634000000,1777634001000,NULL,NULL);
      INSERT INTO session_message VALUES ('msg_opencode2_1','opencode2-session','user',1,
        1777634000500,1777634000500,'{"id":"msg_opencode2_1","type":"user","text":"OpenCode 2 title","time":{"created":1777634000500}}');
      INSERT INTO session_message VALUES ('end','opencode2-session','assistant',2,1,1,'{"text":"answer"}');
      INSERT INTO session_message VALUES ('undo','opencode2-session','user',3,2,2,'{');
      UPDATE session_v2 SET revert = '{"messageID":"undo"}'`)
    expect(read()).toBe('## User\n\nOpenCode 2 title\n\n## Assistant\n\nanswer')
    db.exec('UPDATE session_v2 SET revert = NULL')
    expect(read).toThrow('The full conversation is unavailable.')
    db.exec(`DELETE FROM session_message WHERE id = 'undo';
      UPDATE session_message SET data = '{"content":[]}' WHERE id = 'end';
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, data TEXT, time_updated INTEGER);
      INSERT INTO session_part VALUES ('end','opencode2-session',1,'{',1)`)
    expect(read).toThrow('The full conversation is unavailable.')
    db.exec(`UPDATE session_part SET ordinal = 7;
      INSERT INTO session_part VALUES ('end','opencode2-session',3,'{"id":"keep","type":"text","text":"retained"}',1),
        ('end','opencode2-session',5,'{"id":"boundary","type":"text","text":"discarded"}',1);
      UPDATE session_v2 SET revert = '{"messageID":"end","partID":"boundary"}'`)
    expect(read()).toBe('## User\n\nOpenCode 2 title\n\n## Assistant\n\nretained')
    db.exec('UPDATE session_part SET ordinal = 4 WHERE ordinal = 7')
    expect(read).toThrow('The full conversation is unavailable.')
  } finally {
    db.close()
  }
})

it('exports the latest Gemini snapshot for an existing assistant ID', async () => {
  const filePath = await transcript([
    { type: 'user', content: 'question' },
    { type: 'gemini', id: 'reply', content: 'First' },
    { $set: { lastUpdated: '2026-12-01' } },
    { type: 'gemini', id: 'reply', content: 'First\n\nSecond' }
  ])
  expect(await readSessionConversationMarkdown({ agent: 'gemini', filePath })).toBe(
    '## User\n\nquestion\n\n## Assistant\n\nFirst\n\nSecond'
  )
  await appendFile(filePath, JSON.stringify({ $rewindTo: 'reply' }))
  await expect(readSessionConversationMarkdown({ agent: 'gemini', filePath })).rejects.toThrow(
    'unavailable'
  )
})

it('preserves Codebuddy Markdown whitespace in array blocks', async () => {
  const filePath = await transcript([
    {
      type: 'message',
      role: 'assistant',
      content: [
        { type: 'output_text', text: '    code  ' },
        { type: 'text', text: '  ' },
        { type: 'text', text: 'next  ' }
      ]
    }
  ])
  expect(await readSessionConversationMarkdown({ agent: 'codebuddy', filePath })).toBe(
    '## Assistant\n\n    code  \n\nnext  '
  )
})

it('refuses an imported OpenCode prefix after a WAL commit changes its verified tail or revert', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-markdown-wal-'))
  directories.push(root)
  const dbPath = join(root, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [
    { id: 'chat', directory: root, turns: [{ role: 'user', parts: ['question'] }] }
  ])
  const writer = new SyncDatabase(dbPath)
  const tail = importedOpenCodeTail()
  tail.add('chat-msg-0-1740000060000', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'question' }]
  })
  const proof = tail.finish()
  const imported = { cwd: root, ...proof }
  const read = () =>
    readSqliteConversationMarkdown({
      dbPath,
      sessionId: 'chat',
      platform: process.platform,
      imported
    })
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
    // Commit on a second connection exactly when the reader compares the retained tail.
    expect(
      readSqliteConversationMarkdown({
        dbPath,
        sessionId: 'chat',
        platform: process.platform,
        imported: {
          ...imported,
          get digest() {
            writer.exec(`UPDATE part SET data=json_set(data,'$.text','edited')`)
            return proof.digest
          }
        }
      })
    ).toBe('## User\n\nquestion')
    expect(read).toThrow('unavailable')
    writer.exec(
      `UPDATE part SET data=json_set(data,'$.text','question'); UPDATE session SET revert=json_object('messageID',(SELECT id FROM message))`
    )
    expect(read).toThrow('unavailable')
  } finally {
    writer.close()
  }
})

it('rejects a competing archived Codex ancestor and changes to a pinned prefix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-markdown-lineage-'))
  directories.push(root)
  const sessions = join(root, 'sessions'),
    archive = join(root, 'archived_sessions')
  await Promise.all([mkdir(sessions), mkdir(archive)])
  const parent = await writeCodexHistoryFixture(sessions, '01a17c7f-6f58-7a73-b87a-a8702ff2da17', [
    'first'
  ])
  const child = await writeCodexHistoryFixture(
    sessions,
    '01a17c81-30d1-72f0-b84e-002ddfe6fd47',
    ['last'],
    parent.position
  )
  const sources = await verifiedCodexHistorySources(child.filePath, [sessions])
  const source = { agent: 'codex' as const, filePath: parent.filePath }
  const readIndexed = (suffix: string) =>
    readCodexConversationMarkdown(source.filePath, [sessions], {
      sessionsRoot: sessions,
      read: async () => ({ status: 'found', suffix })
    })
  await expect(readIndexed(basename(child.filePath))).resolves.toContain('last answer')
  // A directory alias would make realpath of the index-derived name equal the admitted rollout.
  await symlink(sessions, join(sessions, 'different-date'), 'junction')
  await expect(readIndexed(join('different-date', basename(child.filePath)))).rejects.toThrow(
    'The full conversation is unavailable.'
  )
  await readCodexMarkdownTurns(child.filePath, [sessions], sources)
  await sources.verify()
  const twin = join(archive, basename(parent.filePath))
  await copyFile(parent.filePath, twin)
  await expect(
    readSessionConversationMarkdown({ agent: 'codex', filePath: child.filePath }, [sessions])
  ).rejects.toThrow('unavailable')
  await expect(sources.verify()).rejects.toThrow('unavailable')
  const contested = await verifiedCodexHistorySources(child.filePath, [sessions])
  await expect(readCodexMarkdownTurns(child.filePath, [sessions], contested)).rejects.toThrow(
    'unavailable'
  )
  await rm(twin)
  await appendFile(parent.filePath, '\n')
  await expect(sources.verify()).rejects.toThrow('changed')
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
