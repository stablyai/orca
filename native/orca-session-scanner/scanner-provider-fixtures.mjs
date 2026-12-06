import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export const additional = [
  ['codex', 'codexSessionsDir', '2025/12/30/rollout-fixture.jsonl'],
  [
    'antigravity',
    'antigravityBrainDir',
    'antigravity-fixture/.system_generated/logs/transcript.jsonl'
  ],
  ['gemini', 'geminiSessionsDir', 'project/chats/gemini.jsonl'],
  ['pi', 'piSessionsDir', 'project/pi.jsonl'],
  ['opencode', 'opencodeStorageDir', 'session/project/opencode-fixture.json'],
  [
    'omp',
    'ompSessionsDir',
    'project/2025-12-30T00-00-00-000Z_00000000-0000-4000-8000-000000000001.jsonl'
  ]
]

export async function seedProviderFixtures({ roots, workspace, olderFixture }) {
  const db = new DatabaseSync(roots.opencodeDbPaths[0])
  db.exec(`
    CREATE TABLE session_v2(id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_created INTEGER,time_updated INTEGER);
    CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,data TEXT,time_created INTEGER,seq INTEGER);
    CREATE TABLE session_part(session_id TEXT,message_id TEXT,ordinal INTEGER,data TEXT,time_updated INTEGER);
  `)
  const ms = olderFixture.getTime() - 6000
  db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?)').run(
    'opencode2-fixture',
    'OpenCode title',
    workspace,
    ms,
    ms
  )
  db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?)').run(
    'message-fixture',
    'opencode2-fixture',
    'user',
    JSON.stringify({ text: 'Prompt for opencode2' }),
    ms,
    1
  )
  db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?)').run(
    'assistant-fixture',
    'opencode2-fixture',
    'assistant',
    JSON.stringify({ content: [] }),
    ms + 1,
    2
  )
  db.prepare('INSERT INTO session_part VALUES(?,?,?,?,?)').run(
    'opencode2-fixture',
    'assistant-fixture',
    1,
    JSON.stringify({ type: 'text', text: 'OpenCode preview answer' }),
    ms + 1
  )
  db.prepare('INSERT INTO session_part VALUES(?,?,?,?,?)').run(
    'opencode2-fixture',
    'assistant-fixture',
    2,
    JSON.stringify({
      type: 'tool',
      name: 'Fixture tool',
      state: { input: 'fixture argument', content: 'fixture result' }
    }),
    ms + 1
  )
  for (let seq = 3; seq <= 6; seq += 1) {
    db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?)').run(
      `tool-only-${seq}`,
      'opencode2-fixture',
      'assistant',
      JSON.stringify({ content: [{ type: 'tool', name: 'Fixture tool' }] }),
      ms + seq,
      seq
    )
  }
  db.close()
  const shadowedLegacy = join(
    roots.opencodeStorageDir,
    'session',
    'project',
    'opencode2-fixture.json'
  )
  await mkdir(dirname(shadowedLegacy), { recursive: true })
  await writeFile(
    shadowedLegacy,
    JSON.stringify({ id: 'opencode2-fixture', title: 'Shadowed legacy' })
  )
  await utimes(shadowedLegacy, olderFixture, olderFixture)
  for (const [agent, key, relative] of additional) {
    const path = join(roots[key], relative)
    const time = new Date(
      olderFixture.getTime() - additional.findIndex((item) => item[0] === agent) * 1000
    )
    let records =
      agent === 'gemini'
        ? [
            { sessionId: 'gemini-fixture', startTime: time.toISOString() },
            {
              type: 'user',
              timestamp: time.toISOString(),
              content: [
                { type: 'text', text: `Prompt for ${agent}` },
                { type: 'text', text: '' }
              ]
            }
          ]
        : [
            {
              type: 'session',
              id: `${agent}-fixture`,
              cwd: workspace,
              timestamp: time.toISOString()
            },
            {
              type: 'message',
              timestamp: time.toISOString(),
              message: { role: 'user', content: `Prompt for ${agent}` }
            }
          ]
    if (agent === 'opencode') {
      const message = join(roots[key], 'message', 'opencode-fixture', 'message-fixture.json')
      const part = join(roots[key], 'part', 'message-fixture', 'text-fixture.json')
      for (const [target, record] of [
        [
          path,
          {
            id: 'opencode-fixture',
            title: 'Legacy title',
            directory: workspace,
            time: { created: time.getTime(), updated: time.getTime() }
          }
        ],
        [message, { role: 'user', time: { created: time.getTime() } }],
        [part, { type: 'text', text: 'Prompt for opencode' }]
      ]) {
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, JSON.stringify(record))
        await utimes(target, time, time)
      }
      continue
    }
    if (agent === 'codex') {
      records = [
        {
          type: 'session_meta',
          timestamp: time.toISOString(),
          payload: { id: 'codex-fixture', cwd: workspace, title: 'Codex title' }
        },
        {
          type: 'response_item',
          timestamp: time.toISOString(),
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Prompt for codex' }]
          }
        },
        {
          type: 'response_item',
          timestamp: time.toISOString(),
          payload: { type: 'function_call', name: 'fixture-tool', arguments: 'fixture argument' }
        },
        {
          type: 'event_msg',
          timestamp: time.toISOString(),
          payload: {
            type: 'user_message',
            message:
              'You are working inside Orca, a multi-agent IDE.\nYour task ID is: task_fixture\n=== TASK ===\nFixture dispatch body'
          }
        }
      ]
    } else if (agent === 'antigravity') {
      records = [
        {
          source: 'USER',
          type: 'REQUEST',
          created_at: time.toISOString(),
          content: '<USER_REQUEST>Prompt for antigravity</USER_REQUEST>'
        }
      ]
    }
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
    await utimes(path, time, time)
    if (agent === 'antigravity') {
      const metadata = join(dirname(roots[key]), 'cache', 'conversation_metadata.json')
      await mkdir(dirname(metadata), { recursive: true })
      await writeFile(
        metadata,
        JSON.stringify({
          conversations: {
            'antigravity-fixture': {
              summary: { Title: 'Sidecar name', WorkspaceURIs: [pathToFileURL(workspace).href] }
            }
          }
        })
      )
      const history = join(dirname(roots[key]), 'history.jsonl')
      await writeFile(
        history,
        `${JSON.stringify({
          display: 'History lookup text',
          workspace,
          timestamp: time.getTime() - 1000
        })}\n`
      )
      const summaries = new DatabaseSync(join(dirname(roots[key]), 'conversation_summaries.db'))
      summaries.exec(
        'CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,workspace_uris TEXT,parent_conversation_id TEXT)'
      )
      try {
        const insert = summaries.prepare('INSERT INTO conversation_summaries VALUES(?,?,?)')
        insert.run('summary-fixture', '[]', 'summary-parent')
        insert.run('summary-parent', JSON.stringify([pathToFileURL(workspace).href]), null)
      } finally {
        summaries.close()
      }
      for (const [id, text, offset] of [
        ['history-fixture', 'History lookup text', 1300],
        ['summary-fixture', 'Summary lookup text', 2700]
      ]) {
        const stamp = new Date(time.getTime() - offset)
        const source = join(roots[key], id, '.system_generated', 'logs', 'transcript.jsonl')
        await mkdir(dirname(source), { recursive: true })
        await writeFile(
          source,
          `${JSON.stringify({
            ...records[0],
            content: text,
            created_at: stamp.toISOString()
          })}\n`
        )
        await utimes(source, stamp, stamp)
      }
      const full = join(dirname(path), 'transcript_full.jsonl')
      const shadowed = join(dirname(path), 'chunks', 'transcript', 'chunk_1.jsonl')
      const artifact = join(
        dirname(dirname(dirname(path))),
        'unrelated',
        '.system_generated',
        'logs',
        'transcript.jsonl'
      )
      for (const target of [full, shadowed, artifact]) {
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, `${JSON.stringify(records[0])}\n`)
        await utimes(target, time, time)
      }
    }
    if (agent === 'omp') {
      const child = `${path.replace(/\.jsonl$/, '')}/fixture-task.jsonl`
      await mkdir(dirname(child), { recursive: true })
      await writeFile(child, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
      await utimes(child, time, time)
    }
  }
}

export function seedJournalFixtures(path, workspace, time) {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT, adopted_native_id TEXT);
    CREATE TABLE journal_chat_state(session_id TEXT, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
    CREATE TABLE journal_items(session_id TEXT, epoch TEXT, hidden INTEGER, root INTEGER, kind TEXT,
      message_role TEXT, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, payload_json TEXT);
  `)
  const stamp = time.getTime() - 7000
  const msg = JSON.stringify({
    itemId: 'journal-message',
    revision: 1,
    observedAt: stamp,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Journal bridge note' }]
    }
  })
  for (const [id, nativeId, host] of [
    ['journal-visible', null, 'local'],
    ['journal-shadowed', 'opencode-fixture', 'local'],
    ['journal-remote', null, 'remote-fixture']
  ]) {
    const record = {
      provider: 'opencode',
      createdAt: stamp,
      updatedAt: stamp,
      location: { executionHostId: host, workspaceId: `repo::${workspace}` }
    }
    db.prepare('INSERT INTO agent_session_records VALUES (?,?,?)').run(
      id,
      JSON.stringify(record),
      nativeId
    )
    db.prepare("INSERT INTO journal_chat_state VALUES (?, 'fixture', 1, ?)").run(id, stamp)
    db.prepare(
      "INSERT INTO journal_items VALUES (?, 'fixture', 0, 1, 'message', 'user', 1, 0, 0, ?)"
    ).run(id, msg)
  }
  db.close()
}

export function indexedRows(directory) {
  return ['rust-index.db', 'node-index.db'].map((filename) =>
    readIndexRows(join(directory, filename))
  )
}

function readIndexRows(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db
      .prepare(`SELECT agent, session_id, file_path, title, cwd, cwd_key, branch,
        created_at, updated_at, message_count, resume_command, codex_home, content_hash,
        content_hash_count FROM sessions ORDER BY agent, session_id, file_path`)
      .all()
  } finally {
    db.close()
  }
}
