import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HERMES_ACP_DIALECT } from '../acp/acp-dialects/hermes-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { probeHermesSubagents } from '../foreign-sqlite-readers/foreign-sqlite-presence'
import { parseHermesSubagentsReadResult } from '../foreign-sqlite-readers/hermes-subagents-result'
import { readHermesSubagents } from '../foreign-sqlite-readers/readers/hermes-subagents'
import SyncDatabase from '../sqlite/sync-database'
import { createHermesChildSessionObserver } from './hermes-child-session-observer'

const tempDirs: string[] = []

function createHermesStateDb(): { dbPath: string; db: SyncDatabase } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-hermes-subagents-'))
  tempDirs.push(dir)
  const dbPath = join(dir, 'state.db')
  const db = new SyncDatabase(dbPath)
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      model TEXT,
      model_config TEXT,
      parent_session_id TEXT,
      started_at REAL NOT NULL,
      ended_at REAL,
      end_reason TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cache_read_tokens INTEGER DEFAULT 0,
      cache_write_tokens INTEGER DEFAULT 0,
      reasoning_tokens INTEGER DEFAULT 0,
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
      tool_call_id TEXT,
      tool_calls TEXT,
      reasoning TEXT,
      reasoning_content TEXT,
      timestamp REAL NOT NULL,
      active INTEGER DEFAULT 1
    );
    CREATE TABLE resumable_subagents (
      subagent_id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      stop_cause TEXT,
      record_json TEXT NOT NULL
    );
    CREATE TABLE async_delegations (
      delegation_id TEXT PRIMARY KEY,
      parent_session_id TEXT,
      origin_session_id TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL,
      dispatched_at REAL NOT NULL,
      event_json TEXT,
      result_json TEXT
    );
    CREATE TABLE state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
  return { dbPath, db }
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Hermes state.db subagent reader and observer', () => {
  it('reads parallel, compressed, nested, multimodal, and failed subagents from Hermes state.db', () => {
    const { dbPath, db } = createHermesStateDb()
    try {
      // Parent session that underwent compression rotation.
      db.prepare(
        `INSERT INTO sessions (id, source, started_at, ended_at, end_reason) VALUES (?, 'acp', 1000, 1050, 'compression')`
      ).run('parent-1')
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, started_at) VALUES (?, 'acp', 'parent-1', 1051)`
      ).run('parent-2')

      // Branch child must NOT be treated as a subagent.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at) VALUES (?, 'acp', 'parent-2', ?, 1055)`
      ).run('branch-1', JSON.stringify({ _branched_from: 'parent-2' }))

      // Subagent 1: running, with resumable_subagents goal + compression continuation + tool call.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason,
                               input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens)
         VALUES ('child-seg-1', 'subagent', 'parent-2', ?, 1060, 1070, 'compression', 400, 100, 70, 30, 60)`
      ).run(JSON.stringify({ _delegate_from: 'parent-2', _subagent_id: 'sa-0-aaaa1111' }))
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, input_tokens, output_tokens, reasoning_tokens)
         VALUES ('child-seg-2', 'subagent', 'child-seg-1', ?, 1071, 200, 50, 20)`
      ).run(JSON.stringify({ _delegate_from: 'parent-2', _subagent_id: 'sa-0-aaaa1111' }))
      db.prepare(
        `INSERT INTO resumable_subagents (subagent_id, state, record_json) VALUES ('sa-0-aaaa1111', 'running', ?)`
      ).run(JSON.stringify({ goal: 'Inspect database migrations', outcome: 'running' }))
      db.prepare(
        `INSERT INTO messages (session_id, role, content, reasoning, tool_calls, timestamp) VALUES
         ('child-seg-1', 'user', 'Inspect database migrations', NULL, NULL, 1060),
         ('child-seg-2', 'assistant', 'Checking schema...', 'Need to inspect DDL', ?, 1072)`
      ).run(
        JSON.stringify([
          { id: 'tc-1', function: { name: 'read_file', arguments: '{"path":"schema.sql"}' } }
        ])
      )
      db.prepare(
        `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp) VALUES
         ('child-seg-2', 'tool', ?, 'tc-1', 1073)`
      ).run(JSON.stringify({ error: 'rate limited', detail: 'x'.repeat(20_000) }))

      db.prepare(
        `INSERT INTO messages (session_id, role, content, tool_calls, timestamp) VALUES
         ('child-seg-2', 'assistant', 'Writing large output', ?, 1074)`
      ).run(
        JSON.stringify([
          'stray-string-entry',
          { id: 'tc-bool', function: { name: 'flag_tool', arguments: true } },
          {
            id: 'tc-big',
            function: {
              name: 'write_file',
              arguments: { path: 'big.txt', content: 'A'.repeat(2_200_000) }
            }
          }
        ])
      )
      // Nested subagent spawned by subagent 1, failed with error in async_delegations + multimodal kickoff.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES ('nested-1', 'subagent', 'child-seg-2', ?, 1075, 1080, 'agent_close')`
      ).run(JSON.stringify({ _delegate_from: 'child-seg-2', _subagent_id: 'sa-1-bbbb2222' }))
      db.prepare(
        `INSERT INTO resumable_subagents (subagent_id, state, record_json) VALUES ('sa-1-bbbb2222', 'resumable', ?)`
      ).run(JSON.stringify({ outcome: 'failed', failure_reason: 'rate_limit' }))
      db.prepare(
        `INSERT INTO async_delegations (delegation_id, parent_session_id, state, dispatched_at, result_json)
         VALUES ('del-1', 'parent-2', 'error', 1074, ?)`
      ).run(
        JSON.stringify({
          results: [{ subagent_id: 'sa-1-bbbb2222', status: 'failed', error: '429 rate limited' }]
        })
      )
      const multimodalKickoff = `\u0000json:${JSON.stringify([
        { type: 'text', text: 'Verify screenshot alignment' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
      ])}`
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp) VALUES ('nested-1', 'user', ?, 1075)`
      ).run(multimodalKickoff)

      const snap = readHermesSubagents({
        dbPath,
        parentSessionId: 'parent-1',
        messageCursors: {}
      })
      expect(snap.status).toBe('ok')
      expect(snap.children).toHaveLength(2)

      expect(snap.children[0]).toMatchObject({
        id: 'sa-0-aaaa1111',
        segmentIds: ['child-seg-1', 'child-seg-2'],
        state: 'working',
        label: 'Inspect database migrations',
        tokens: 850,
        hasMoreMessages: false
      })
      expect(snap.children[0]!.messages.map((m) => m.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'assistant'
      ])
      expect(snap.children[0]!.messages[1]).toMatchObject({
        role: 'assistant',
        text: 'Checking schema...',
        reasoning: 'Need to inspect DDL',
        toolCalls: [{ id: 'tc-1', name: 'read_file', input: { path: 'schema.sql' } }]
      })
      expect(snap.children[0]!.messages[2]).toMatchObject({
        role: 'tool',
        toolCallId: 'tc-1',
        toolError: true
      })
      expect(snap.children[0]!.messages[3]?.toolCalls).toEqual([
        { id: 'tc-bool', name: 'flag_tool', input: true },
        {
          id: 'tc-big',
          name: 'write_file',
          input: { path: 'big.txt', content: 'A'.repeat(2048) }
        }
      ])

      expect(snap.children[1]).toMatchObject({
        id: 'sa-1-bbbb2222',
        parentId: 'sa-0-aaaa1111',
        state: 'failed',
        label: 'Verify screenshot alignment',
        error: '429 rate limited'
      })

      // Incremental cursor read returns zero duplicate messages.
      const mergedCursors: Record<string, number> = {}
      for (const child of snap.children) {
        Object.assign(mergedCursors, child.nextCursors)
      }
      const second = readHermesSubagents({
        dbPath,
        parentSessionId: 'parent-1',
        messageCursors: mergedCursors
      })
      expect(second.children[0]!.messages).toEqual([])
      expect(second.children[1]!.messages).toEqual([])
    } finally {
      db.close()
    }
  })

  it('reports failed child tools even when the exit code follows a long output', () => {
    const { dbPath, db } = createHermesStateDb()
    try {
      db.prepare("INSERT INTO sessions (id, source, started_at) VALUES ('root', 'acp', 1000)").run()
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('child', 'subagent', 'root', ?, 1001)`
      ).run(JSON.stringify({ _delegate_from: 'root', _subagent_id: 'sa-0-aaaaaaaa' }))
      const results = {
        terminal: JSON.stringify({ output: 'x'.repeat(18_000), exit_code: 7, error: null }),
        process: JSON.stringify({ returncode: -9 }),
        rejected: JSON.stringify({ ok: false }),
        encoded: `\u0000json:${JSON.stringify([{ type: 'text', text: '{"exit_code":2}' }])}`,
        passed: JSON.stringify({ exit_code: 0, returncode: 1 }),
        pending: JSON.stringify({ exit_code: null, returncode: 1 }),
        diagnostic: JSON.stringify({ output: 'exit_code: 7', exit_code: '1' })
      }
      const insert = db.prepare(
        `INSERT INTO messages (session_id, role, tool_call_id, content, timestamp)
         VALUES ('child', 'tool', ?, ?, 1002)`
      )
      for (const [id, content] of Object.entries(results)) {
        insert.run(id, content)
      }

      const snap = readHermesSubagents({ dbPath, parentSessionId: 'root', messageCursors: {} })
      const messages = snap.children[0]!.messages
      expect(messages).toHaveLength(Object.keys(results).length)
      expect(messages[0]?.text).not.toContain('exit_code')
      expect(messages.filter((m) => m.toolError).map((m) => m.toolCallId)).toEqual([
        'terminal',
        'process',
        'rejected',
        'encoded'
      ])
    } finally {
      db.close()
    }
  })

  it('streams live child progress into AcpTimelineTranslator and yields to native subagent_update without duplicates', async () => {
    vi.useFakeTimers()
    const { dbPath, db } = createHermesStateDb()
    try {
      db.prepare(
        `INSERT INTO sessions (id, source, started_at) VALUES ('root-1', 'acp', 1000)`
      ).run()
      // Historical completed subagent present before attach.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES ('old-child', 'subagent', 'root-1', ?, 1001, 1005, 'agent_close')`
      ).run(JSON.stringify({ _delegate_from: 'root-1', _subagent_id: 'sa-old' }))

      const translator = new AcpTimelineTranslator({
        sessionId: 'root-1',
        dialect: HERMES_ACP_DIALECT
      })
      translator.openPrompt('msg-1', 2000)

      let pollCount = 0
      let parentTurnOpen = true
      const emittedEvents: unknown[] = []
      const observer = createHermesChildSessionObserver(
        {
          launch: { args: ['acp'], env: {} },
          providerSessionId: 'root-1',
          deferred: true,
          isParentTurnOpen: () => parentTurnOpen,
          emit: (method, params) => {
            emittedEvents.push(...translator.notification(method, params, 2100))
          },
          now: () => Date.now()
        },
        {
          dbPath,
          initialPollDelayMs: 250,
          activePollMs: 1_000,
          readSubagents: async (query) => {
            pollCount += 1
            return readHermesSubagents(query)
          }
        }
      )

      // Deferred attach seed records historical child without emitting; observer stays dormant.
      await vi.advanceTimersByTimeAsync(0)
      observer.start?.()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pollCount).toBe(1)
      expect(translator.subagents.drainEvidence()).toEqual([])

      // Spawn a live subagent and trigger via delegate_task tool_call.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, input_tokens, output_tokens)
         VALUES ('live-child', 'subagent', 'root-1', ?, 2050, 120, 30)`
      ).run(JSON.stringify({ _delegate_from: 'root-1', _subagent_id: 'sa-live' }))
      db.prepare(
        `INSERT INTO resumable_subagents (subagent_id, state, record_json) VALUES ('sa-live', 'running', ?)`
      ).run(JSON.stringify({ goal: 'Summarize test failures', outcome: 'running' }))
      db.prepare(
        `INSERT INTO messages (session_id, role, content, tool_calls, timestamp)
         VALUES ('live-child', 'assistant', 'Found 2 failures.', ?, 2060)`
      ).run(
        JSON.stringify([
          { id: 'c1', function: { name: 'terminal', arguments: '{"command":"pytest"}' } }
        ])
      )

      observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'parent-del-1',
        title: 'delegate_task: Summarize test failures',
        status: 'in_progress'
      })

      await vi.advanceTimersByTimeAsync(300)
      const liveEvidence = translator.subagents.drainEvidence()
      expect(liveEvidence[0]).toMatchObject({
        type: 'live',
        child: {
          handle: { idKind: 'task_id', id: 'sa-live' },
          state: 'working',
          description: 'Summarize test failures',
          totalTokens: 150
        }
      })
      expect(
        liveEvidence.some((e) => e.type === 'operation' && e.operation?.toolName === 'terminal')
      ).toBe(true)

      // Complete child in DB and complete delegate_task -> immediate drain + settled reply + early stop.
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp)
         VALUES ('live-child', 'assistant', 'All 2 failures fixed.', 2080)`
      ).run()
      db.prepare(
        `UPDATE sessions SET ended_at = 2081, end_reason = 'agent_close' WHERE id = 'live-child'`
      ).run()
      db.prepare(
        `UPDATE resumable_subagents SET state = 'completed' WHERE subagent_id = 'sa-live'`
      ).run()

      observer.observeUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'parent-del-1',
        status: 'completed'
      })

      await vi.advanceTimersByTimeAsync(0)
      const completedEvidence = translator.subagents.drainEvidence()
      expect(completedEvidence.at(-1)).toMatchObject({
        type: 'ended',
        handle: { idKind: 'task_id', id: 'sa-live' },
        outcome: 'succeeded',
        lastMessage: 'All 2 failures fixed.'
      })
      expect(emittedEvents.length).toBeGreaterThan(0)
      const pollsAfterSettle = pollCount
      await vi.advanceTimersByTimeAsync(30_000)
      expect(pollCount).toBe(pollsAfterSettle)

      // Unclosed delegate_task + orphaned working child stops polling after idle cutoff once parent turn closes.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('orphan-child', 'subagent', 'root-1', ?, 3000)`
      ).run(JSON.stringify({ _delegate_from: 'root-1', _subagent_id: 'sa-orphan' }))
      observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'cancelled-del',
        title: 'delegate_task',
        status: 'in_progress'
      })
      parentTurnOpen = false
      await vi.advanceTimersByTimeAsync(200_000)
      const orphanSettled = translator.subagents.drainEvidence()
      expect(orphanSettled.at(-1)).toMatchObject({
        type: 'ended',
        handle: { idKind: 'task_id', id: 'sa-orphan' },
        outcome: 'unknown'
      })
      const pollsAfterCutoff = pollCount
      await vi.advanceTimersByTimeAsync(300_000)
      expect(pollCount).toBe(pollsAfterCutoff)
      observer.dispose()

      // Kept-session restore (reopening=true, deferred=false) seeds pre-existing working child immediately.
      const keptEmitted: unknown[] = []
      const keptObserver = createHermesChildSessionObserver(
        {
          launch: { args: ['acp'], env: {} },
          providerSessionId: 'root-1',
          deferred: false,
          reopening: true,
          emit: (_m, p) => keptEmitted.push(p),
          now: () => Date.now()
        },
        {
          dbPath,
          readSubagents: async (query) => readHermesSubagents(query)
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(keptEmitted).toContainEqual(
        expect.objectContaining({ childSessionId: 'sa-orphan', state: 'working' })
      )
      keptObserver.dispose()

      // Brand-new chat (deferred !== true) does 0 polls on startup, and native subagent_update mutes before debounce.
      let suppressedPolls = 0
      const emittedWhenNative: unknown[] = []
      const nativeObserver = createHermesChildSessionObserver(
        {
          launch: { args: ['acp'], env: {} },
          providerSessionId: 'root-1',
          emit: (_m, p) => emittedWhenNative.push(p),
          now: () => Date.now()
        },
        {
          dbPath,
          initialPollDelayMs: 250,
          readSubagents: async (query) => {
            suppressedPolls += 1
            return readHermesSubagents(query)
          }
        }
      )
      await vi.advanceTimersByTimeAsync(5_000)
      expect(suppressedPolls).toBe(0)
      nativeObserver.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'del-native',
        title: 'delegate_task',
        status: 'in_progress'
      })
      nativeObserver.observeUpdate({
        sessionUpdate: 'subagent_update',
        sessionId: 'native-uuid-1',
        state: { state: 'running' }
      })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(suppressedPolls).toBe(0)
      expect(emittedWhenNative).toEqual([])
      nativeObserver.dispose()
    } finally {
      db.close()
    }
  })

  it('keeps a silent child running while its heartbeat advances and settles it once the heartbeat stops', async () => {
    vi.useFakeTimers()
    const { dbPath, db } = createHermesStateDb()
    try {
      db.prepare(
        `INSERT INTO sessions (id, source, started_at) VALUES ('root-quiet', 'acp', 1000)`
      ).run()
      const insertChild = db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES (?, 'subagent', 'root-quiet', ?, 1001)`
      )
      for (const id of ['finishes', 'dies']) {
        insertChild.run(
          id,
          JSON.stringify({ _delegate_from: 'root-quiet', _subagent_id: `sa-${id}` })
        )
      }

      const translator = new AcpTimelineTranslator({
        sessionId: 'root-quiet',
        dialect: HERMES_ACP_DIALECT
      })
      translator.openPrompt('msg-1', 2000)
      const observer = createHermesChildSessionObserver(
        {
          launch: { args: ['acp'], env: {} },
          providerSessionId: 'root-quiet',
          isParentTurnOpen: () => false,
          emit: (method, params) => {
            translator.notification(method, params, 2100)
          },
          now: () => Date.now()
        },
        {
          dbPath,
          readSubagents: async (query) =>
            parseHermesSubagentsReadResult(readHermesSubagents(query))!
        }
      )
      observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'del-quiet',
        title: 'delegate_task',
        status: 'in_progress'
      })

      const saveHeartbeat = db.prepare(
        `UPDATE sessions SET last_activity_at = ? WHERE parent_session_id = 'root-quiet'`
      )
      for (let minute = 0; minute < 10; minute += 1) {
        saveHeartbeat.run(Date.now() / 1000)
        await vi.advanceTimersByTimeAsync(60_000)
      }
      const quietEvidence = translator.subagents.drainEvidence()
      expect(quietEvidence.filter((e) => e.type === 'live')).toHaveLength(2)
      expect(quietEvidence.filter((e) => e.type === 'ended')).toEqual([])

      db.prepare(
        `UPDATE sessions SET ended_at = 3000, end_reason = 'agent_close' WHERE id = 'finishes'`
      ).run()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(translator.subagents.drainEvidence().filter((e) => e.type === 'ended')).toEqual([
        expect.objectContaining({
          handle: expect.objectContaining({ id: 'sa-finishes' }),
          outcome: 'succeeded'
        })
      ])

      await vi.advanceTimersByTimeAsync(200_000)
      expect(translator.subagents.drainEvidence().filter((e) => e.type === 'ended')).toEqual([
        expect.objectContaining({
          handle: expect.objectContaining({ id: 'sa-dies' }),
          outcome: 'unknown'
        })
      ])
      observer.dispose()
    } finally {
      db.close()
    }
  })

  it('keeps running nested subagents alive past the 64-child cap and does not settle truncated active rows as unknown', async () => {
    vi.useFakeTimers()
    const { dbPath, db } = createHermesStateDb()
    try {
      db.prepare(
        `INSERT INTO sessions (id, source, started_at) VALUES ('root-64', 'acp', 1000)`
      ).run()

      // 1 running direct child with 1 running nested child started early, plus 62 newer finished direct children.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('direct-live-1', 'subagent', 'root-64', ?, 1001)`
      ).run(JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-direct-live-1' }))
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('nested-live-1', 'subagent', 'direct-live-1', ?, 1002)`
      ).run(JSON.stringify({ _delegate_from: 'direct-live-1', _subagent_id: 'sa-nested-live-1' }))

      const insertFinished = db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES (?, 'subagent', 'root-64', ?, ?, ?, 'agent_close')`
      )
      for (let i = 1; i <= 62; i += 1) {
        insertFinished.run(
          `done-${i}`,
          JSON.stringify({ _delegate_from: 'root-64', _subagent_id: `sa-done-${i}` }),
          1100 + i,
          1200 + i
        )
      }

      const translator = new AcpTimelineTranslator({
        sessionId: 'root-64',
        dialect: HERMES_ACP_DIALECT
      })
      translator.openPrompt('msg-1', 2000)

      const observer = createHermesChildSessionObserver(
        {
          launch: { args: ['acp'], env: {} },
          providerSessionId: 'root-64',
          isParentTurnOpen: () => true,
          emit: (method, params) => {
            translator.notification(method, params, 2100)
          },
          now: () => Date.now()
        },
        {
          dbPath,
          initialPollDelayMs: 250,
          activePollMs: 1_000,
          readSubagents: async (query) => {
            const raw = readHermesSubagents(query)
            const parsed = parseHermesSubagentsReadResult(raw)
            expect(parsed).not.toBeNull()
            return parsed!
          }
        }
      )

      observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'del-1',
        title: 'delegate_task',
        status: 'in_progress'
      })
      await vi.advanceTimersByTimeAsync(300)
      const initialEvidence = translator.subagents.drainEvidence()
      expect(initialEvidence).toContainEqual(
        expect.objectContaining({
          type: 'live',
          child: expect.objectContaining({
            handle: expect.objectContaining({ idKind: 'task_id', id: 'sa-nested-live-1' }),
            state: 'working'
          })
        })
      )

      // Adding a 64th direct subagent fills level 1 to 64, pushing total subagents to 65.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('direct-live-2', 'subagent', 'root-64', ?, 1500)`
      ).run(JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-direct-live-2' }))

      await vi.advanceTimersByTimeAsync(1_000)
      const after64thEvidence = translator.subagents.drainEvidence()
      expect(
        after64thEvidence.some((e) => e.type === 'ended' && e.handle.id === 'sa-nested-live-1')
      ).toBe(false)

      // Nested child keeps streaming and completes cleanly even though its started_at is older than done-1..62.
      db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp)
         VALUES ('nested-live-1', 'assistant', 'Nested work finished.', 1600)`
      ).run()
      db.prepare(
        `UPDATE sessions SET ended_at = 1601, end_reason = 'agent_close' WHERE id = 'nested-live-1'`
      ).run()

      await vi.advanceTimersByTimeAsync(1_000)
      const completedNested = translator.subagents.drainEvidence()
      expect(completedNested).toContainEqual(
        expect.objectContaining({
          type: 'ended',
          handle: expect.objectContaining({ idKind: 'task_id', id: 'sa-nested-live-1' }),
          outcome: 'succeeded',
          lastMessage: 'Nested work finished.'
        })
      )

      // History-only truncation (>64 total rows, <64 live) still settles a genuinely deleted active row on the next poll.
      insertFinished.run(
        'done-63',
        JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-done-63' }),
        1163,
        1263
      )
      insertFinished.run(
        'done-64',
        JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-done-64' }),
        1164,
        1264
      )
      db.prepare(`DELETE FROM sessions WHERE id = 'direct-live-2'`).run()
      const historyOnlySnap = parseHermesSubagentsReadResult(
        readHermesSubagents({
          dbPath,
          parentSessionId: 'root-64',
          messageCursors: {},
          activeChildIds: ['sa-direct-live-1', 'sa-direct-live-2']
        })
      )
      expect(historyOnlySnap?.children).toHaveLength(64)
      expect(historyOnlySnap?.activeTruncated).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1_000)
      const deletedEvidence = translator.subagents.drainEvidence()
      expect(deletedEvidence).toContainEqual(
        expect.objectContaining({
          type: 'ended',
          handle: expect.objectContaining({ idKind: 'task_id', id: 'sa-direct-live-2' }),
          outcome: 'unknown'
        })
      )

      // A long (35-hop) compressed running subagent and its nested child stay visible on a fresh read
      // with empty activeChildIds even behind 64 newer finished direct children.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES ('comp-live-seg-0', 'subagent', 'root-64', ?, 1005, 1006, 'compression')`
      ).run(JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-comp-live' }))
      const insertCompHop = db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES (?, 'subagent', ?, ?, ?, ?, ?)`
      )
      for (let hop = 1; hop <= 34; hop += 1) {
        insertCompHop.run(
          `comp-live-seg-${hop}`,
          `comp-live-seg-${hop - 1}`,
          JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-comp-live' }),
          1006 + hop,
          1007 + hop,
          'compression'
        )
      }
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('comp-live-seg-35', 'subagent', 'comp-live-seg-34', ?, 1039)`
      ).run(JSON.stringify({ _delegate_from: 'root-64', _subagent_id: 'sa-comp-live' }))
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('comp-nested-live', 'subagent', 'comp-live-seg-35', ?, 1043)`
      ).run(JSON.stringify({ _delegate_from: 'comp-live-seg-35', _subagent_id: 'sa-comp-nested' }))

      const compressedReopenSnap = parseHermesSubagentsReadResult(
        readHermesSubagents({ dbPath, parentSessionId: 'root-64', messageCursors: {} })
      )
      // The clock stepped back on the final rotation. Its live tip still follows segment 34.
      expect(
        compressedReopenSnap?.children.find((child) => child.segmentIds.includes('comp-live-seg-0'))
      ).toMatchObject({
        state: 'working',
        segmentIds: Array.from({ length: 36 }, (_, i) => `comp-live-seg-${i}`)
      })
      expect(compressedReopenSnap?.activeTruncated).toBeUndefined()
      expect(compressedReopenSnap?.children.map((child) => child.id)).toContain('sa-comp-live')
      expect(compressedReopenSnap?.children.map((child) => child.id)).toContain('sa-comp-nested')
      db.prepare(
        `DELETE FROM sessions WHERE id LIKE 'comp-live-seg-%' OR id = 'comp-nested-live'`
      ).run()

      // Genuine >64 live overflow: 64 newer live children push direct-live-1 out of the 64-slot cap.
      const insertLive = db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES (?, 'subagent', 'root-64', ?, ?)`
      )
      for (let i = 3; i <= 66; i += 1) {
        insertLive.run(
          `direct-live-${i}`,
          JSON.stringify({ _delegate_from: 'root-64', _subagent_id: `sa-direct-live-${i}` }),
          2000 + i
        )
      }

      const overflowSnap = parseHermesSubagentsReadResult(
        readHermesSubagents({ dbPath, parentSessionId: 'root-64', messageCursors: {} })
      )
      expect(overflowSnap?.children).toHaveLength(64)
      expect(overflowSnap?.activeTruncated).toBe(true)

      await vi.advanceTimersByTimeAsync(1_000)
      const overflowEvidence = translator.subagents.drainEvidence()
      expect(
        overflowEvidence.some((e) => e.type === 'ended' && e.handle.id === 'sa-direct-live-1')
      ).toBe(false)

      // Poll 1 settles direct-live-66 (freeing slot 64); poll 2 pulls direct-live-1 back in via activeChildIds despite its older ended_at.
      db.prepare(
        `UPDATE sessions SET ended_at = 2500, end_reason = 'agent_close' WHERE id = 'direct-live-66'`
      ).run()
      db.prepare(
        `UPDATE sessions SET ended_at = 2400, end_reason = 'agent_close' WHERE id = 'direct-live-1'`
      ).run()

      await vi.advanceTimersByTimeAsync(2_000)
      const settledOverflow = translator.subagents.drainEvidence()
      expect(settledOverflow).toContainEqual(
        expect.objectContaining({
          type: 'ended',
          handle: expect.objectContaining({ idKind: 'task_id', id: 'sa-direct-live-1' }),
          outcome: 'succeeded'
        })
      )
      observer.dispose()
    } finally {
      db.close()
    }
  })

  it('finds live descendants under an older finished parent on reopen and invalidates the settled stamp when activeChildIds changes', async () => {
    vi.useFakeTimers()
    const { dbPath, db } = createHermesStateDb()
    try {
      db.prepare(
        `INSERT INTO sessions (id, source, started_at) VALUES ('root-reopen', 'acp', 1000)`
      ).run()
      // Older finished parent P with a running nested child, plus newer finished parent Q with 63 finished children.
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES ('parent-p', 'subagent', 'root-reopen', ?, 100, 200, 'agent_close')`
      ).run(JSON.stringify({ _delegate_from: 'root-reopen', _subagent_id: 'sa-parent-p' }))
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at)
         VALUES ('child-of-p', 'subagent', 'parent-p', ?, 150)`
      ).run(JSON.stringify({ _delegate_from: 'parent-p', _subagent_id: 'sa-child-of-p' }))
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES ('parent-q', 'subagent', 'root-reopen', ?, 90, 300, 'agent_close')`
      ).run(JSON.stringify({ _delegate_from: 'root-reopen', _subagent_id: 'sa-parent-q' }))
      const insertQChild = db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason)
         VALUES (?, 'subagent', 'parent-q', ?, ?, ?, 'agent_close')`
      )
      for (let i = 0; i < 63; i += 1) {
        insertQChild.run(
          `q-child-${i}`,
          JSON.stringify({ _delegate_from: 'parent-q', _subagent_id: `sa-q-child-${i}` }),
          240 + i,
          250 + i
        )
      }

      const reopenSnap = parseHermesSubagentsReadResult(
        readHermesSubagents({ dbPath, parentSessionId: 'root-reopen', messageCursors: {} })
      )
      expect(reopenSnap?.children).toHaveLength(64)
      expect(reopenSnap?.activeTruncated).toBeUndefined()
      expect(reopenSnap?.children.map((child) => child.id)).toContain('sa-parent-p')
      expect(reopenSnap?.children.map((child) => child.id)).toContain('sa-child-of-p')

      // Advance system time past STAMP_SETTLE_MS so the DB triplet stamp is settled.
      vi.setSystemTime(Date.now() + 10_000)
      const firstProbe = await probeHermesSubagents({
        dbPath,
        parentSessionId: 'root-reopen',
        messageCursors: {},
        activeChildIds: ['sa-child-of-p', 'sa-other']
      })
      expect(firstProbe && 'cache' in firstProbe && typeof firstProbe.cache === 'function').toBe(
        true
      )
      if (firstProbe && 'cache' in firstProbe && firstProbe.cache) {
        firstProbe.cache(reopenSnap!)
      }

      const sameActiveProbe = await probeHermesSubagents({
        dbPath,
        parentSessionId: 'root-reopen',
        messageCursors: {},
        activeChildIds: ['sa-child-of-p', 'sa-other']
      })
      expect(sameActiveProbe).toEqual({ value: { status: 'unchanged', children: [] } })

      const shrunkActiveProbe = await probeHermesSubagents({
        dbPath,
        parentSessionId: 'root-reopen',
        messageCursors: {},
        activeChildIds: ['sa-child-of-p']
      })
      expect(shrunkActiveProbe && 'cache' in shrunkActiveProbe).toBe(true)
    } finally {
      db.close()
    }
  })
})
