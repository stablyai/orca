import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readThroughReaderEntry } from '../../db/reader-worker/orchestration-reader-test-fixture'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { toSqliteUtcTimestamp } from '../../db/utc-timestamp'
import { readWorkerDispatchUsage } from './worker-dispatch-usage'
import { summarizeWorkerPromptCache } from './worker-dispatch-usage-summary'
import { recordSettledWorkerUsage } from './worker-usage-recorder'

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
      // that never launched, the one that was never ready, and the remote one.
      unknownRuns: 7
    })
    expect(byAgent.get('codex')).toMatchObject({ first: { runs: 1 }, unknownRuns: 0 })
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
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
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
