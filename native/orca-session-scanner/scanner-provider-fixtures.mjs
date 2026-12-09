import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export async function writeFixture(path, content, time) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  await utimes(path, time, time)
}

function jsonLines(records) {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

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

/** Newer out-of-scope sessions that must not push an older in-scope one past a limit of 1. */
export async function seedScopedFixtures({ roots, scoped, other, olderFixture }) {
  const db = new DatabaseSync(roots.opencodeDbPaths[0])
  const insert = db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?)')
  const base = olderFixture.getTime() - 60_000
  const sessions = [
    ['scoped-opencode2', scoped, 0],
    ['other-opencode2-a', other, 1],
    ['other-opencode2-b', other, 2]
  ]
  for (const [id, directory, offset] of sessions) {
    insert.run(id, id, directory, base + offset * 1000, base + offset * 1000)
  }
  db.close()
  const rollouts = [
    ['scoped-codex', scoped, 0],
    ['other-codex-a', other, 1],
    ['other-codex-b', other, 2],
    ['other-codex-c', other, 3]
  ]
  for (const [id, cwd, offset] of rollouts) {
    // Half a second apart from the OpenCode rows: equal times would only test tie order.
    const time = new Date(base + offset * 1000 - 500)
    const timestamp = time.toISOString()
    await writeFixture(
      join(roots.codexSessionsDir, '2025', '12', '29', `rollout-${id}.jsonl`),
      jsonLines([
        { type: 'session_meta', timestamp, payload: { id, cwd } },
        { type: 'event_msg', timestamp, payload: { type: 'user_message', message: id } }
      ]),
      time
    )
  }
}

// Rows and issues only: Node skips out-of-scope heads, so its read counters differ.
export async function scopedProviderScans(scan, roots) {
  const rows = async (extra) => {
    const messages = await scan({ ...roots, limit: 1, limitPerAgent: 1, ...extra })
    delete messages.at(-1).value.work
    return messages
  }
  return { scopedProviders: await rows({}), scopeOnlyProviders: await rows({ scopeOnly: true }) }
}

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
  const insertMessage = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
  const insertPart = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)')
  const session = 'opencode2-fixture'
  const assistant = 'assistant-fixture'
  insertMessage.run(
    'message-fixture',
    session,
    'user',
    JSON.stringify({ text: 'Prompt for opencode2' }),
    ms,
    1
  )
  insertMessage.run(assistant, session, 'assistant', JSON.stringify({ content: [] }), ms + 1, 2)
  const parts = [
    { type: 'text', text: 'OpenCode preview answer' },
    {
      type: 'tool',
      name: 'Fixture tool',
      state: { input: 'fixture argument', content: 'fixture result' }
    }
  ]
  for (const [index, part] of parts.entries()) {
    insertPart.run(session, assistant, index + 1, JSON.stringify(part), ms + 1)
  }
  const toolOnly = JSON.stringify({ content: [{ type: 'tool', name: 'Fixture tool' }] })
  for (let seq = 3; seq <= 6; seq += 1) {
    insertMessage.run(`tool-only-${seq}`, session, 'assistant', toolOnly, ms + seq, seq)
  }
  db.close()
  const shadowedLegacy = join(
    roots.opencodeStorageDir,
    'session',
    'project',
    'opencode2-fixture.json'
  )
  await writeFixture(
    shadowedLegacy,
    JSON.stringify({
      id: 'opencode2-fixture',
      title: 'Shadowed legacy'
    }),
    olderFixture
  )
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
        await writeFixture(target, JSON.stringify(record), time)
      }
      continue
    }
    if (agent === 'codex') {
      records = [
        ['session_meta', { id: 'codex-fixture', cwd: workspace, title: 'Codex title' }],
        [
          'response_item',
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Prompt for codex' }]
          }
        ],
        [
          'response_item',
          { type: 'function_call', name: 'fixture-tool', arguments: 'fixture argument' }
        ],
        [
          'event_msg',
          {
            type: 'user_message',
            message:
              'You are working inside Orca, a multi-agent IDE.\nYour task ID is: task_fixture\n=== TASK ===\nFixture dispatch body'
          }
        ]
      ].map(([type, payload]) => ({ type, timestamp: time.toISOString(), payload }))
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
    await writeFixture(path, jsonLines(records), time)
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
        await writeFixture(
          source,
          jsonLines([
            {
              ...records[0],
              content: text,
              created_at: stamp.toISOString()
            }
          ]),
          stamp
        )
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
        await writeFixture(target, jsonLines(records.slice(0, 1)), time)
      }
    }
    if (agent === 'omp') {
      const child = `${path.replace(/\.jsonl$/, '')}/fixture-task.jsonl`
      await writeFixture(child, jsonLines(records), time)
    }
  }
}

export function seedJournalFixtures(path, workspace, time) {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT, adopted_native_id TEXT);
    CREATE TABLE journal_chat_state(session_id TEXT, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
    CREATE TABLE journal_items(session_id TEXT, epoch TEXT, hidden INTEGER, root INTEGER, kind TEXT,
      message_role TEXT, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, payload_json TEXT, context_clear INTEGER NOT NULL DEFAULT 0);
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
      "INSERT INTO journal_items VALUES (?, 'fixture', 0, 1, 'message', 'user', 1, 0, 0, ?, 0)"
    ).run(id, msg)
  }
  seedRankingChats(db, workspace, stamp)
  db.close()
}

// Journal chats whose index order, commit slices, posting budget and score ties affect search.
function seedRankingChats(db, workspace, stamp) {
  const long = 'slicefiller '.repeat(16_000)
  const flood = Array.from({ length: 5500 }, () => 'budgetword')
  const chats = [
    { id: 'rank-flood-a', provider: 'claude', offset: -1000, texts: flood },
    { id: 'rank-flood-b', provider: 'claude', offset: -2000, texts: flood },
    { id: 'rank-antigravity-new', provider: 'antigravity', offset: -3000, texts: ['tiebreakword'] },
    { id: 'rank-between', provider: 'claude', offset: -4000, texts: ['tiebreakword'] },
    { id: 'rank-antigravity-old', provider: 'antigravity', offset: -5000, texts: ['tiebreakword'] },
    { id: 'rank-large', provider: 'claude', offset: -6000, texts: [long, long] },
    { id: 'rank-buried', provider: 'codex', offset: -500, texts: ['budgetword'] }
  ]
  db.exec('BEGIN')
  const item = db.prepare(
    "INSERT INTO journal_items VALUES (?, 'fixture', 0, 1, 'message', 'user', ?, 0, 0, ?, 0)"
  )
  for (const { id, provider, offset, texts } of chats) {
    const at = stamp + offset
    const record = {
      provider,
      createdAt: at,
      updatedAt: at,
      location: { executionHostId: 'local', workspaceId: `repo::${workspace}` }
    }
    db.prepare('INSERT INTO agent_session_records VALUES (?,?,NULL)').run(
      id,
      JSON.stringify(record)
    )
    db.prepare("INSERT INTO journal_chat_state VALUES (?, 'fixture', ?, ?)").run(
      id,
      texts.length,
      at
    )
    texts.forEach((text, n) => {
      const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
      item.run(
        id,
        n + 1,
        JSON.stringify({ itemId: `${id}-${n}`, revision: 1, observedAt: at, body })
      )
    })
  }
  db.exec('COMMIT')
}

export function indexedRows(directory) {
  return ['rust-index.db', 'node-index.db'].map((filename) =>
    readIndexRows(join(directory, filename))
  )
}

export function indexedOrder(directory) {
  return ['rust-index.db', 'node-index.db'].map((filename) => {
    const path = join(directory, filename)
    return {
      // Row ids decide candidate cutoffs and ties, so insertion order is part of parity.
      sessions: readSqlRows(path, 'SELECT file_path FROM sessions ORDER BY id'),
      generation: readSqlRows(path, "SELECT value FROM meta WHERE key = 'index_generation'")
    }
  })
}

export function indexedDetailRows(directory) {
  return ['rust-index.db', 'node-index.db'].map((filename) => {
    const path = join(directory, filename)
    return {
      messages: readSqlRows(
        path,
        `SELECT s.agent, s.session_id, s.file_path, m.role, m.ts, m.text_truncated,
          f.user_text, f.assistant_text, f.tool_text, f.identifiers
          FROM messages m JOIN sessions s ON s.id = m.session_row_id
          JOIN messages_fts f ON f.rowid = m.id
          ORDER BY s.agent, s.session_id, s.file_path, m.role, m.ts, f.user_text,
          f.assistant_text, f.identifiers`
      ),
      files: readSqlRows(path, 'SELECT path, byte_offset, size_bytes FROM files ORDER BY path')
    }
  })
}

export function writeIdentifierFixture(path, modified) {
  const user = {
    type: 'user',
    sessionId: 'identifier-shadow',
    timestamp: modified.toISOString(),
    cwd: dirname(path),
    message: { role: 'user', content: 'shadowcheck HTML5Parser H264 Abc_Def parseJSONResponse' }
  }
  return writeFixture(path, `${JSON.stringify(user)}\n`, modified)
}

function readIndexRows(path) {
  return readSqlRows(
    path,
    `SELECT agent, session_id, file_path, title, cwd, cwd_key, branch,
        created_at, updated_at, message_count, resume_command, codex_home, content_hash,
        content_hash_count FROM sessions ORDER BY agent, session_id, file_path`
  )
}

function readSqlRows(path, sql) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

export function assertParity(actual, expected, path = 'response') {
  if (isDeepStrictEqual(actual, expected)) {
    return
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    assert.equal(Array.isArray(actual), Array.isArray(expected), path)
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path)
    for (const key of Object.keys(expected)) {
      assertParity(actual[key], expected[key], `${path}.${key}`)
    }
    return
  }
  assert.deepEqual(actual, expected, path)
}

export function normalizeScopedWork(work) {
  // Upstream's sliding pool may complete different candidates before the cutoff.
  for (const read of [work.read, ...work.agents.map((agent) => agent.read)]) {
    assert.equal(read.done + (read.skipped ?? 0), read.total)
    delete read.done
    delete read.skipped
  }
  assert.ok(work.contentBytesRead >= 0)
  delete work.contentBytesRead
}
