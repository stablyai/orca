import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import type { AutomationUsageInput } from '../../../../../shared/backend/backend-service-contract'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { readWorkerDispatchUsage, summarizeWorkerPromptCache } from './worker-dispatch-usage'
import { recordSettledWorkerUsage } from './worker-usage-recorder'

const HOUR = 60 * 60_000
const NOW = Date.parse('2026-06-01T12:00:00Z')

function known(read: number): AutomationRunUsage {
  return {
    status: 'known',
    provider: 'claude',
    model: null,
    inputTokens: 10_000,
    outputTokens: 500,
    cacheReadTokens: read,
    cacheWriteTokens: 100_000 - 10_000 - read,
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

const dbs: OrchestrationDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
})

function settle(db: OrchestrationDb, dispatchId: string, completedAt: number): void {
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET status = 'completed', dispatched_at = ?, completed_at = ? WHERE id = ?"
    )
    .run(
      new Date(completedAt - HOUR / 2).toISOString(),
      new Date(completedAt).toISOString(),
      dispatchId
    )
}

describe('worker Dispatch usage', () => {
  it('records each settled Dispatch once and splits first from resumed per agent', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'worker task' })
    const first = createRootDispatch(db, task.id, 'term_worker')
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, start_options)
         VALUES (?, 'succeeded', 'accepted', 'wt-1', ?)`
      )
      .run(first.id, JSON.stringify({ agent: 'claude' }))
    settle(db, first.id, NOW - 3 * HOUR)
    // A follow-up has no worker row of its own: its agent is the worker's it follows.
    const nextTask = db.createTask({ runId: 'run_legacy_local', spec: 'follow-up task' })
    const followUp = createRootDispatch(db, nextTask.id, 'term_other')
    db.db
      .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
      .run(first.id, followUp.id)
    settle(db, followUp.id, NOW - 2 * HOUR)
    // The same terminal handed a new task continues its session too, created the same second.
    const lastTask = db.createTask({ runId: 'run_legacy_local', spec: 'retained task' })
    const retained = createRootDispatch(db, lastTask.id, 'term_worker')
    db.db
      .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
      .run(db.getDispatchContextById(first.id)?.created_at ?? '', retained.id)
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, start_options)
         VALUES (?, 'succeeded', 'accepted', 'wt-1', ?)`
      )
      .run(retained.id, JSON.stringify({ agent: 'claude' }))
    settle(db, retained.id, NOW - HOUR)

    const inputs: AutomationUsageInput[] = []
    const reads = [80_000, 90_000, 30_000]
    const clients = {
      claudeUsage: {
        getAutomationRunUsage: async (input: AutomationUsageInput) => {
          inputs.push(input)
          return known(reads.shift() ?? 0)
        }
      },
      codexUsage: null
    }
    await recordSettledWorkerUsage(db, clients, NOW)
    await recordSettledWorkerUsage(db, clients, NOW)

    expect(inputs).toHaveLength(3)
    expect(inputs.map((input) => input.worktreeId)).toEqual(['wt-1', 'wt-1', 'wt-1'])
    const [claude] = summarizeWorkerPromptCache(readWorkerDispatchUsage(db, { now: NOW }))
    expect(claude.agent).toBe('claude')
    // Newest first: the two resumed Dispatches were collected before the first one.
    expect(claude.summary.resumed).toMatchObject({ runs: 2, cacheReadTokens: 170_000 })
    expect(claude.summary.first).toMatchObject({ runs: 1, cacheReadTokens: 30_000 })
  })
})
