import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readThroughReaderEntry } from '../../db/reader-worker/orchestration-reader-test-fixture'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { toSqliteUtcTimestamp } from '../../db/utc-timestamp'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { readWorkerDispatchUsage } from './worker-dispatch-usage'
import { summarizeWorkerPromptCache } from './worker-dispatch-usage-summary'
import { recordSettledWorkerUsage } from './worker-usage-recorder'
import { noteDispatchTurnStart } from './dispatch-turn-start'
import { readChatRecords } from '../../../../usage/agent-window/chat-records'
import { recordChatResponseUsage } from '../../../../usage/agent-window/chat-response-usage-ledger'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock('../../../../usage/agent-window/chat-records', () => ({ readChatRecords: vi.fn() }))

const MINUTE = 60_000
const NOW = Date.parse('2026-06-01T12:00:00Z')

function known(provider: 'claude' | 'codex', read: number): AutomationRunUsage {
  return {
    status: 'known',
    provider,
    model: null,
    inputTokens: provider === 'codex' ? 100_000 : 10_000,
    outputTokens: 500,
    cacheReadTokens: read,
    cacheWriteTokens: provider === 'codex' ? null : 90_000 - read,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: 'provider-session',
    attribution: 'provider_session_time_window',
    collectedAt: NOW,
    unavailableReason: null,
    unavailableMessage: null
  }
}

let dir: string
let stopReading: () => void
const dbs: OrchestrationDb[] = []
function openDb(): OrchestrationDb {
  const db = new OrchestrationDb(path.join(dir, `orchestration-${dbs.length}.db`))
  dbs.push(db)
  return db
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orca-worker-dispatch-usage-'))
  stopReading = readThroughReaderEntry()
})
afterEach(() => {
  stopReading()
  for (const db of dbs.splice(0)) {
    db.close()
  }
  rmSync(dir, { recursive: true, force: true })
})

describe('worker Dispatch usage', () => {
  it('records each settled Dispatch once, and measures only Dispatches with a session to themselves', async () => {
    const db = openDb()
    const dispatch = (
      handle: string,
      createdMinutesAgo: number,
      completedMinutesAgo: number,
      start: object | null,
      followUpOf?: string
    ): string => {
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `task for ${handle}` })
      const { id } = createRootDispatch(db, task.id, handle)
      db.db
        .prepare(
          `UPDATE dispatch_contexts SET status = 'completed', created_at = ?, dispatched_at = ?,
             completed_at = ?, follow_up_of_dispatch_id = ? WHERE id = ?`
        )
        .run(
          toSqliteUtcTimestamp(NOW - createdMinutesAgo * MINUTE),
          new Date(NOW - createdMinutesAgo * MINUTE).toISOString(),
          new Date(NOW - completedMinutesAgo * MINUTE).toISOString(),
          followUpOf ?? null,
          id
        )
      if (start) {
        db.db
          .prepare(
            `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, start_options)
             VALUES (?, 'succeeded', 'accepted', 'wt-1', ?)`
          )
          .run(id, JSON.stringify(start))
      }
      return id
    }
    const first = dispatch('term_a', 240, 180, { agent: 'claude' })
    // A follow-up that started fresh, in its own terminal, inherits the agent and has its session to itself.
    dispatch('term_b', 120, 90, null, first)
    // A reuse start names no agent; its launch receipt names the one running there.
    dispatch('term_c', 60, 50, { agent: null, launch: { effective: { agent: 'codex' } } })
    // Two Dispatches to one terminal created the same second, the later within the meter's tail.
    dispatch('term_d', 30, 29, { agent: 'claude' })
    dispatch('term_d', 30, 20, { agent: 'claude' })
    // Its first read fails; the next pass reads it again.
    dispatch('term_e', 12, 10, { agent: 'claude' })
    const flakyStart = NOW - 12 * MINUTE
    let flaked = false
    // A start that failed before any chat or terminal took it launched no agent.
    const unbound = dispatch('term_g', 4, 3, { agent: 'claude' })
    db.db.prepare('UPDATE dispatch_contexts SET assignee_handle = NULL WHERE id = ?').run(unbound)
    // A never-ready start keeps its terminal bound, but Orca never typed its brief.
    const neverReady = dispatch('term_h', 4, 3, { agent: 'claude' })
    db.db
      .prepare(
        `UPDATE worker_dispatches SET state = 'failed', stage = 'agent_readiness' WHERE dispatch_id = ?`
      )
      .run(neverReady)
    // An SSH worker's worktree id can repeat on this machine, whose logs are not its own.
    const remote = dispatch('term_i', 4, 3, { agent: 'claude' })
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(JSON.stringify({ kind: 'ssh', targetId: 'host-a' }), remote)
    // A follow-up to this one is admitted while its usage is being read.
    const raced = dispatch('term_f', 8, 7, { agent: 'claude' })
    const racedStart = NOW - 8 * MINUTE

    // A follow-up that reopened the conversation in a new terminal shares its provider session.
    const reopened = dispatch('term_j', 40, 35, { agent: 'claude' })
    const reopening = dispatch('term_k', 33, 31, { agent: 'claude' }, reopened)
    for (const [id, handle] of [
      [reopened, 'term_j'],
      [reopening, 'term_k']
    ]) {
      db.db
        .prepare(
          `INSERT INTO worker_terminal_resources
             (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, resume_session)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          `resource_${handle}`,
          id,
          id,
          handle,
          JSON.stringify({ providerSession: { key: 'session_id', id: 'reopened-session' } })
        )
    }

    const inputs: AutomationUsageInput[] = []
    const client = (provider: 'claude' | 'codex') => ({
      getAutomationRunUsage: async (input: AutomationUsageInput) => {
        inputs.push(input)
        if (input.startedAt === flakyStart && !flaked) {
          flaked = true
          throw new Error('usage scan failed')
        }
        if (input.startedAt === racedStart) {
          dispatch('term_f', 6, 5, null, raced)
        }
        return known(provider, 60_000)
      }
    })
    const clients = { claudeUsage: client('claude'), codexUsage: client('codex') }
    await recordSettledWorkerUsage(db, clients, NOW)
    // After the failed read's cool-down.
    await recordSettledWorkerUsage(db, clients, NOW + 11 * MINUTE)

    // Read: the first Dispatch, its fresh follow-up, the reuse start, the retried one (twice) and the raced one.
    expect(inputs.filter((input) => input.startedAt === flakyStart)).toHaveLength(2)
    expect(inputs).toHaveLength(6)
    // A scan from before the settle delay may lack the worker's last turn.
    expect(inputs.map((input) => (input.scanStartedAfter ?? 0) - (input.completedAt ?? 0))).toEqual(
      inputs.map(() => 90_000)
    )
    const byAgent = new Map(
      summarizeWorkerPromptCache(readWorkerDispatchUsage(db, { now: NOW })).map((entry) => [
        entry.agent,
        entry.summary
      ])
    )
    expect(byAgent.get('claude')).toMatchObject({
      first: { runs: 3, cacheReadTokens: 180_000 },
      resumed: { runs: 0 },
      // The two that shared a terminal, the raced one, its follow-up in the same terminal, the start
      // that never launched, the one that was never ready, the remote one, and the reopened two.
      unknownRuns: 9
    })
    expect(byAgent.get('codex')).toMatchObject({ first: { runs: 1 }, unknownRuns: 0 })
  })
})

describe('usage of a deleted worker Dispatch', () => {
  const recorded = { agent: 'claude', resumed: false, usage: known('claude', 60_000) }
  const settledWithUsage = (db: OrchestrationDb, handle: string): string => {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `task for ${handle}` })
    const { id } = createRootDispatch(db, task.id, handle)
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', completed_at = ?, usage = ? WHERE id = ?"
      )
      .run(new Date(NOW - MINUTE).toISOString(), JSON.stringify(recorded), id)
    return id
  }

  for (const reset of ['resetAll', 'resetTasks'] as const) {
    it(`survives ${reset}, and never counts beside a row that still exists`, () => {
      const db = openDb()
      const id = settledWithUsage(db, 'term_a')
      db.db
        .prepare(
          'INSERT INTO worker_usage_history (dispatch_id, usage, completed_at) VALUES (?, ?, ?)'
        )
        .run(id, JSON.stringify(recorded), new Date(NOW - MINUTE).toISOString())
      expect(readWorkerDispatchUsage(db, { now: NOW })).toEqual([recorded])
      db.resets[reset]()
      expect(db.dispatches.getDispatchContextById(id)).toBeUndefined()
      expect(readWorkerDispatchUsage(db, { now: NOW })).toEqual([recorded])
    })
  }

  // v57 also runs the migration steps; v58 only the late additions.
  for (const stamp of [57, 58]) {
    it(`is kept after an upgrade from a v${stamp} database without the history`, () => {
      const seeded = openDb()
      const file = path.join(dir, 'orchestration-0.db')
      const kept = settledWithUsage(seeded, 'term_a')
      dbs.pop()!.close()
      const raw = new Database(file)
      raw.exec(
        'DROP TRIGGER trg_dispatch_contexts_keep_usage; DROP TABLE worker_usage_history; ALTER TABLE dispatch_contexts DROP COLUMN usage;'
      )
      raw.pragma(`user_version = ${stamp}`)
      raw.close()

      const db = new OrchestrationDb(file)
      dbs.push(db)
      expect(db.dispatches.getDispatchContextById(kept)?.status).toBe('completed')
      settledWithUsage(db, 'term_b')
      db.resets.resetTasks()
      expect(readWorkerDispatchUsage(db, { now: NOW })).toEqual([recorded])
    })
  }
})

describe('a follow-up queued in a busy chat', () => {
  // After this process started, as the response ledger requires.
  const at = (second: number): number => Date.parse('2099-06-01T12:00:00Z') + second * 1_000
  const chat = 'chat-kept'
  const taskMessage = (dispatchId: string) => ({
    from: {
      kind: 'agent' as const,
      senders: [],
      orchestration: {
        message: 'task' as const,
        runId: 'run_legacy_local',
        taskId: 'task',
        dispatchId
      }
    }
  })
  function chatDispatch(
    db: OrchestrationDb,
    sentAt: number,
    completedAt: number,
    turnStartedAt: number | null
  ): string {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'chat task' })
    const { id } = createRootDispatch(db, task.id, `term_${sentAt}`)
    db.db
      .prepare(
        'UPDATE dispatch_contexts SET assignee_orca_session_id = ?, created_at = ?, dispatched_at = ? WHERE id = ?'
      )
      .run(chat, toSqliteUtcTimestamp(sentAt), new Date(sentAt).toISOString(), id)
    if (turnStartedAt !== null) {
      noteDispatchTurnStart(() => db, taskMessage(id), turnStartedAt)
      // A retried hand-over of the same task keeps the first start.
      noteDispatchTurnStart(() => db, taskMessage(id), turnStartedAt + 30_000)
    }
    db.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed', completed_at = ? WHERE id = ?")
      .run(new Date(completedAt).toISOString(), id)
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, start_options)
         VALUES (?, 'succeeded', 'accepted', 'wt-1', '{"agent":"grok"}')`
      )
      .run(id)
    return id
  }
  const recordedUsage = (db: OrchestrationDb, id: string): AutomationRunUsage => {
    const row = db.db.prepare('SELECT usage FROM dispatch_contexts WHERE id = ?').get(id)
    return JSON.parse(String(row?.usage)).usage
  }
  const respond = (session: string, second: number, inputTokens: number) =>
    recordChatResponseUsage(session, at(second), {
      inputTokens,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 1
    })
  const runsGrok = (session: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only the record's provider and chain.
    vi.mocked(readChatRecords).mockReturnValue({
      getRecord: () => ({
        provider: 'grok',
        providerHandleChain: [{ handle: { nativeId: session } }]
      })
    } as unknown as ReturnType<typeof readChatRecords>)
  const record = (db: OrchestrationDb) =>
    recordSettledWorkerUsage(db, { claudeUsage: null, codexUsage: null }, at(600))

  it("counts from its own turn's start, leaving the earlier turn's responses to that turn", async () => {
    runsGrok('grok-queued')
    const db = openDb()
    const first = chatDispatch(db, at(0), at(60), at(1))
    // Sent at 50 s, while the first still ran; its own turn began at 70 s.
    const followUp = chatDispatch(db, at(50), at(120), at(70))
    respond('grok-queued', 30, 100)
    respond('grok-queued', 55, 20)
    respond('grok-queued', 65, 3)
    respond('grok-queued', 90, 5_000)
    await record(db)
    expect(recordedUsage(db, first)).toMatchObject({ status: 'known', inputTokens: 123 })
    expect(recordedUsage(db, followUp)).toMatchObject({ status: 'known', inputTokens: 5_000 })
  })

  it('stops at the next turn to start, though that task was sent after one still waiting', async () => {
    runsGrok('grok-reordered')
    const db = openDb()
    const first = chatDispatch(db, at(0), at(60), at(1))
    const overtaken = chatDispatch(db, at(40), at(150), at(110))
    // Sent last, then moved ahead of the waiting one.
    const overtaking = chatDispatch(db, at(50), at(100), at(70))
    respond('grok-reordered', 30, 100)
    respond('grok-reordered', 90, 20)
    respond('grok-reordered', 140, 3)
    await record(db)
    expect([first, overtaken, overtaking].map((id) => recordedUsage(db, id).inputTokens)).toEqual([
      100, 3, 20
    ])
  })

  it('is unknown when the chat refused its task, whatever the chat answered next', async () => {
    runsGrok('grok-refused')
    const db = openDb()
    const handOver = (orcaSessionId: string) => {
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'refused task' })
      const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
        creator: {
          kind: 'session',
          orcaSessionId: createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
        },
        maxDepth: 10,
        taskId: task.id,
        startOptions: { agent: 'grok' }
      })
      db.db
        .prepare(
          "UPDATE dispatch_contexts SET assignee_orca_session_id = ?, created_at = '2099-06-01 12:00:00' WHERE id = ?"
        )
        .run(orcaSessionId, dispatch.id)
      noteDispatchTurnStart(() => db, taskMessage(dispatch.id), at(1))
      return { taskId: task.id, dispatchId: dispatch.id }
    }
    const atStart = handOver('chat-refused-at-start')
    db.workerDispatches.failWorkerStart(atStart.dispatchId, 'dispatch_input', 'refused')
    const afterStart = handOver('chat-refused-after-start')
    db.workerDispatches.markWorkerDispatchReady(afterStart.dispatchId)
    db.workerReports.settleWorkerReport({
      ...afterStart,
      outcome: 'failed',
      result: 'refused',
      startFailure: { status: 'failed', reason: 'refused' }
    })
    respond('grok-refused', 30, 100)
    for (const { dispatchId } of [atStart, afterStart]) {
      db.db
        .prepare('UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?')
        .run(new Date(at(2)).toISOString(), dispatchId)
    }
    await record(db)
    for (const { dispatchId } of [atStart, afterStart]) {
      expect(recordedUsage(db, dispatchId)).toMatchObject({ status: 'unavailable' })
    }
  })

  it('is unknown, with the turn before it, when its start was never stored', async () => {
    runsGrok('grok-older')
    const seeded = openDb()
    const first = chatDispatch(seeded, at(0), at(60), at(1))
    dbs.pop()!.close()
    const file = path.join(dir, 'orchestration-0.db')
    const raw = new Database(file)
    raw.exec('ALTER TABLE dispatch_contexts DROP COLUMN turn_started_at')
    raw.close()
    // An upgrade: the row from before the column has no start, and one after it does.
    const db = new OrchestrationDb(file)
    dbs.push(db)
    const later = chatDispatch(db, at(200), at(260), at(201))
    const unstarted = chatDispatch(db, at(270), at(330), null)
    respond('grok-older', 30, 100)
    respond('grok-older', 230, 40)
    respond('grok-older', 300, 7)
    await record(db)
    for (const id of [first, later, unstarted]) {
      expect(recordedUsage(db, id)).toMatchObject({
        status: 'unavailable',
        unavailableReason: 'ambiguous_session',
        inputTokens: null
      })
    }
  })

  it('stores the start when the chat hands the queued task over, not when it is queued', async () => {
    const db = openDb()
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'queued task' })
    const { id } = createRootDispatch(db, task.id, 'term_queued')
    const startedAt = () =>
      db.db.prepare('SELECT turn_started_at FROM dispatch_contexts WHERE id = ?').get(id)
        ?.turn_started_at
    const rig = await createQueuedMessageTestRig({
      hostDeps: {
        turnContext: {
          plan: async () => null,
          handedOver: (_sessionId, message) => noteDispatchTurnStart(() => db, message)
        }
      }
    })
    try {
      const running = await rig.workingSend()
      const queued = rig.send('queued task', 'queue-if-active', {
        internal: true,
        ...taskMessage(id)
      })
      expect(await queued.result).toMatchObject({ ok: true, value: { queued: {} } })
      expect(startedAt()).toBeNull()
      await rig.settleRejected(running, 'the running turn ended')
      await eventually(() => expect(startedAt()).toEqual(expect.any(String)))
    } finally {
      await rig.dispose()
    }
  })
})

describe('paired-server worker Dispatch usage', () => {
  it("reads a worker that ran on a paired server from that server, never from this host's logs", async () => {
    const db = openDb()
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'remote task' })
    const { id } = createRootDispatch(db, task.id, 'term_remote')
    const startedAt = NOW - 20 * MINUTE
    const completedAt = NOW - 10 * MINUTE
    db.db
      .prepare(
        `UPDATE dispatch_contexts SET status = 'completed', created_at = ?, dispatched_at = ?,
           completed_at = ? WHERE id = ?`
      )
      .run(
        toSqliteUtcTimestamp(startedAt),
        new Date(startedAt).toISOString(),
        new Date(completedAt).toISOString(),
        id
      )
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, start_options)
         VALUES (?, 'succeeded', 'accepted', 'wt-remote', ?)`
      )
      .run(id, JSON.stringify({ agent: 'claude', on: 'env-a' }))
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES (?, 'env-a', 'host-a', 'peer-a')`
      )
      .run(id)
    const local = { getAutomationRunUsage: async () => known('claude', 0) }
    const asked: unknown[] = []
    await recordSettledWorkerUsage(
      db,
      { claudeUsage: local, codexUsage: local },
      NOW,
      async (environmentId, request) => {
        asked.push({ environmentId, request })
        return known('claude', 70_000)
      }
    )
    expect(asked).toEqual([
      {
        environmentId: 'env-a',
        request: { dispatchId: id, agent: 'claude', startedAt, completedAt, nextStartedAt: null }
      }
    ])
    expect(summarizeWorkerPromptCache(readWorkerDispatchUsage(db, { now: NOW }))).toEqual([
      expect.objectContaining({
        agent: 'claude',
        summary: expect.objectContaining({
          first: expect.objectContaining({ cacheReadTokens: 70_000 })
        })
      })
    ])
  })

  it('passes the next Dispatch to the same terminal to the paired server, so its window stops there', async () => {
    const db = openDb()
    const settle = (handle: string, createdAt: number, completedAt: number | null): string => {
      const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `task ${createdAt}` })
      const { id } = createRootDispatch(db, task.id, handle)
      db.db
        .prepare(
          `UPDATE dispatch_contexts SET status = ?, created_at = ?, dispatched_at = ?, completed_at = ?
            WHERE id = ?`
        )
        .run(
          completedAt === null ? 'dispatched' : 'completed',
          toSqliteUtcTimestamp(createdAt),
          new Date(createdAt).toISOString(),
          completedAt === null ? null : new Date(completedAt).toISOString(),
          id
        )
      db.db
        .prepare(
          `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, start_options)
           VALUES (?, 'succeeded', 'accepted', 'wt-remote', ?)`
        )
        .run(id, JSON.stringify({ agent: 'grok', on: 'env-a' }))
      db.db
        .prepare(
          `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
           VALUES (?, 'env-a', 'host-a', 'peer-a')`
        )
        .run(id)
      return id
    }
    const first = settle('term_kept', NOW - 20 * MINUTE, NOW - 10 * MINUTE)
    const nextAt = NOW - 10 * MINUTE + 10_000
    settle('term_kept', nextAt, null)
    const asked: { dispatchId: string; nextStartedAt: number | null }[] = []
    await recordSettledWorkerUsage(
      db,
      { claudeUsage: null, codexUsage: null },
      NOW,
      async (_env, request) => {
        asked.push(request)
        return known('claude', 0)
      }
    )
    expect(asked).toMatchObject([{ dispatchId: first, nextStartedAt: nextAt }])
  })
})
