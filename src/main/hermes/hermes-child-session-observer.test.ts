import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HERMES_ACP_DIALECT } from '../acp/acp-dialects/hermes-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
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
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, ended_at, end_reason, input_tokens, output_tokens)
         VALUES ('child-seg-1', 'subagent', 'parent-2', ?, 1060, 1070, 'compression', 500, 100)`
      ).run(JSON.stringify({ _delegate_from: 'parent-2', _subagent_id: 'sa-0-aaaa1111' }))
      db.prepare(
        `INSERT INTO sessions (id, source, parent_session_id, model_config, started_at, input_tokens, output_tokens)
         VALUES ('child-seg-2', 'subagent', 'child-seg-1', ?, 1071, 200, 50)`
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
      await vi.advanceTimersByTimeAsync(90_000)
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
})
