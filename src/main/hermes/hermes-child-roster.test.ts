import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { HERMES_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/hermes-child-sessions'
import { HERMES_ACP_DIALECT } from '../acp/acp-dialects/hermes-dialect'
import { AcpHistoryJournalOverlay } from '../acp/history/acp-history-journal-overlay'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { parseHermesSubagentsReadResult } from '../foreign-sqlite-readers/hermes-subagents-result'
import { readHermesSubagents } from '../foreign-sqlite-readers/readers/hermes-subagents'
import { createProviderTimelineAssembler } from '../native-chat/agent-session-timeline/provider-timeline-assembler'
import SyncDatabase from '../sqlite/sync-database'
import { HermesChildRoster } from './hermes-child-roster'
import { createHermesChildSessionObserver } from './hermes-child-session-observer'

it('keeps the real child reply and tool call when Hermes folds a handoff into an assistant row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-handoff-'))
  const dbPath = join(dir, 'state.db')
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT,
        model_config TEXT, started_at REAL, ended_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT,
        content TEXT, tool_calls TEXT, timestamp REAL, _compressed_summary INTEGER);
      INSERT INTO sessions (id, source, started_at) VALUES ('root', 'acp', 1000);
      INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
        VALUES ('child', 'subagent', 'root', '{"_delegate_from":"root","_subagent_id":"sa-0-aaaaaaaa"}', 1001);
    `)
    const add = db.prepare(
      "INSERT INTO messages VALUES (NULL, 'child', 'assistant', ?, ?, 1002, ?)"
    )
    const summary = `[CONTEXT COMPACTION — REFERENCE ONLY] ${'x'.repeat(20000)}\n\n--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---`
    const replay =
      '[STILL IN PROGRESS — this is the active request, restated after the compaction boundary because it was not finished yet. Continue it; do not start over.]\nContinue the delegated task.'
    add.run(summary, '[{"id":"call_0","function":{"name":"read_file"}}]', 1)
    add.run(`${summary}\n\n${replay}`, null, 1)
    add.run(`${summary}\n\nFound it.`, null, 1)
    const quote = '[CONTEXT COMPACTION — REFERENCE ONLY] is a marker.'
    add.run(quote, null, 0)
    const child = readHermesSubagents({ dbPath, parentSessionId: 'root', messageCursors: {} })
      .children[0]!
    expect(child.messages.flatMap((m) => m.text ?? [])).toEqual(['Found it.', quote])
    expect(child.messages[0]?.toolCalls?.[0]?.name).toBe('read_file')
    expect(child.nextCursors.child).toBe(4)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps a reused child tool ID after compaction without duplicating the copied call', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-calls-'))
  const dbPath = join(dir, 'state.db')
  const db = new SyncDatabase(dbPath)
  const overlay = new AcpHistoryJournalOverlay()
  const timeline = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat',
    agent: 'hermes',
    generation: 'gen',
    namespace: 'root'
  })
  try {
    const translator = new AcpTimelineTranslator({ sessionId: 'root', dialect: HERMES_ACP_DIALECT })
    const roster = new HermesChildRoster({ providerSessionId: 'root' }, (payload) => {
      for (const event of translator.notification(HERMES_CHILD_UPDATE_METHOD, payload, 1001)) {
        timeline.apply(event)
      }
    })
    const poll = (): void => {
      const snapshot = readHermesSubagents({
        dbPath,
        parentSessionId: 'root',
        messageCursors: roster.messageCursors
      })
      roster.applySnapshot(parseHermesSubagentsReadResult(snapshot)!.children[0]!, false)
    }
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT,
        model_config TEXT, started_at REAL, ended_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, message_uid TEXT,
        content TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL, active INTEGER DEFAULT 1);
      INSERT INTO sessions (id, source, started_at) VALUES ('root', 'acp', 1000);
      INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
        VALUES ('child', 'subagent', 'root', '{"_delegate_from":"root","_subagent_id":"sa-0-aaaaaaaa"}', 1001);
    `)
    const call =
      db.prepare(`INSERT INTO messages (session_id, role, message_uid, tool_calls, timestamp)
        VALUES ('child', 'assistant', ?, '[{"id":"call_0","function":{"name":"read_file"}}]', 1002)`)
    const result =
      db.prepare(`INSERT INTO messages (session_id, role, tool_call_id, content, timestamp)
        VALUES ('child', 'tool', 'call_0', ?, 1003)`)

    call.run('first')
    result.run('before')
    poll()
    // A retained pair is written to new row IDs before the next invocation.
    db.exec('UPDATE messages SET active = 0')
    call.run('first')
    result.run('before')
    call.run('second')
    poll()
    // The child temporarily disappears before the result reaches the observer.
    roster.reconcileMissing(new Set())
    // A timed-out child can save its last result after its session has ended.
    db.exec("UPDATE sessions SET ended_at = 1003 WHERE id = 'child'")
    poll()
    result.run('after')
    poll()

    const tools = overlay
      .created()
      .map((item) => item.body)
      .filter((item) => item.kind === 'tool-call')
    expect(tools).toMatchObject([
      { name: 'read_file', state: 'completed', output: { head: 'before' } },
      { name: 'read_file', state: 'completed', output: { head: 'after' } }
    ])
  } finally {
    timeline.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps one id per child when Hermes stores its _subagent_id after the first read', async () => {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'hermes-late-id-'))
  const dbPath = join(dir, 'state.db')
  const db = new SyncDatabase(dbPath)
  const observers: ReturnType<typeof createHermesChildSessionObserver>[] = []
  const attach = (reopening: boolean, carriedChildIds?: string[]) => {
    const translator = new AcpTimelineTranslator({ sessionId: 'root', dialect: HERMES_ACP_DIALECT })
    translator.openPrompt('msg-1', 1000)
    const observer = createHermesChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: 'root',
        reopening,
        carriedChildIds,
        isParentTurnOpen: () => true,
        emit: (method, params) => {
          translator.notification(method, params, 1001)
        },
        now: () => Date.now()
      },
      {
        dbPath,
        readSubagents: async (query) => parseHermesSubagentsReadResult(readHermesSubagents(query))!
      }
    )
    observers.push(observer)
    const ids = new Set<string>()
    const poll = async () => {
      await vi.advanceTimersByTimeAsync(10_000)
      const evidence = translator.subagents.drainEvidence()
      const live = evidence.flatMap((e) => (e.type === 'live' ? [e.child] : []))
      const ended = evidence.flatMap((e) => (e.type === 'ended' ? [e] : []))
      for (const { handle } of [...live, ...ended]) {
        ids.add(handle.id)
      }
      return { live, ended, ids: [...ids].sort() }
    }
    return { translator, observer, poll }
  }
  try {
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT,
        model_config TEXT, started_at REAL, ended_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
        tool_calls TEXT, tool_call_id TEXT, timestamp REAL, active INTEGER DEFAULT 1);
      CREATE TABLE resumable_subagents (subagent_id TEXT, state TEXT, record_json TEXT);
      INSERT INTO sessions VALUES ('root', 'acp', NULL, NULL, 1000, NULL),
        ('child', 'subagent', 'root', '{"_delegate_from":"root"}', 1001, NULL),
        ('nested', 'subagent', 'child', '{"_delegate_from":"child"}', 1002, NULL);
    `)
    const say = db.prepare(`INSERT INTO messages (session_id, role, content, timestamp)
      VALUES ('child', 'assistant', ?, 1003)`)
    say.run('Reading the schema.')
    const first = attach(false)
    first.observer.observeUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call',
      title: 'delegate_task',
      status: 'in_progress'
    })
    expect(await first.poll()).toMatchObject({ ids: ['child', 'nested'], ended: [] })

    db.exec(`
      UPDATE sessions SET model_config = json_set(model_config, '$._subagent_id', 'sa-' || id)
        WHERE source = 'subagent';
      INSERT INTO resumable_subagents VALUES ('sa-child', 'running', '{"goal":"Inspect migrations"}');
    `)
    say.run('Checking the migrations.')
    const late = await first.poll()
    expect(late).toMatchObject({ ids: ['child', 'nested'], ended: [] })
    expect(late.live.at(-1)).toMatchObject({ description: 'Inspect migrations' })
    first.observer.dispose()

    const second = attach(true)
    // An agent kept from an older Orca build carries its child under the _subagent_id.
    second.translator.subagents.translate(
      [{ id: 'sa-child', state: 'working' }],
      { thread: 'root' },
      1001
    )
    expect(await second.poll()).toMatchObject({
      ids: ['child', 'nested', 'sa-child', 'sa-nested'],
      ended: [
        { handle: { id: 'sa-child' }, outcome: 'unknown' },
        { handle: { id: 'sa-nested' }, outcome: 'unknown' }
      ]
    })
    expect(second.translator.subagents.openIds).toEqual(['child', 'nested'])
    say.run('All migrations are safe.')
    db.exec(`
      UPDATE sessions SET ended_at = 1004 WHERE id = 'child';
      UPDATE resumable_subagents SET state = 'completed';
    `)
    expect((await second.poll()).ended).toMatchObject([
      { handle: { id: 'child' }, outcome: 'succeeded', lastMessage: 'All migrations are safe.' }
    ])
    second.observer.dispose()

    // A child that ended before the attach settles its rows whether they are carried before or after the read.
    const third = attach(true, ['sa-child', 'child'])
    const carry = (id: string) =>
      third.translator.subagents.translate([{ id, state: 'working' }], { thread: 'root' }, 1001)
    carry('sa-child')
    const { ended } = await third.poll()
    expect(ended).toMatchObject([
      { handle: { id: 'sa-child' }, outcome: 'succeeded' },
      { handle: { id: 'child' }, outcome: 'succeeded' },
      { handle: { id: 'sa-nested' }, outcome: 'unknown' }
    ])
    carry('child')
    expect(third.translator.subagents.openIds).toEqual(['nested'])
  } finally {
    for (const observer of observers) {
      observer.dispose()
    }
    vi.useRealTimers()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
