import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readRunningWorkerDispatchesForUsageCutoff } from '../../db/worker-dispatch/running-worker-dispatches-read'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../db/reader-worker/orchestration-reader-entry'
import {
  DISPATCH_MAX_COST_USD_ENV,
  DISPATCH_MAX_TOKENS_ENV,
  DISPATCH_USAGE_CUTOFF_POLL_MS_ENV,
  readDispatchUsageCutoffConfig,
  runWorkerDispatchUsageCutoffPass,
  type DispatchUsageCutoffConfig
} from './worker-dispatch-usage-cutoff'

const dbs: OrchestrationDb[] = []
const dirs: string[] = []
afterEach(() => {
  closeOrchestrationReader()
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function openDb(filename = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(filename)
  dbs.push(db)
  return db
}

function usage(overrides: Partial<AutomationRunUsage>): AutomationRunUsage {
  return {
    status: 'known',
    provider: 'claude',
    model: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: null,
    attribution: null,
    collectedAt: 0,
    unavailableReason: null,
    unavailableMessage: null,
    ...overrides
  }
}

function runningDispatch(db: OrchestrationDb, startOptions: object = { agent: 'claude' }): string {
  const runId = db.runs.createRun({
    objective: 'cutoff',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskSpec: 'run away',
    taskRunId: runId,
    startOptions
  })
  db.db
    .prepare(`UPDATE worker_dispatches SET worktree_id = 'wt-1' WHERE dispatch_id = ?`)
    .run(dispatch.id)
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return dispatch.id
}

const tokens50k: DispatchUsageCutoffConfig = {
  maxTokens: 50_000,
  maxCostUsd: null,
  pollMs: 60_000,
  enabled: true
}

describe('readDispatchUsageCutoffConfig', () => {
  it('is off unless a positive threshold is set, and floors the poll interval', () => {
    expect(readDispatchUsageCutoffConfig({}).enabled).toBe(false)
    expect(
      readDispatchUsageCutoffConfig({
        [DISPATCH_MAX_TOKENS_ENV]: 'abc',
        [DISPATCH_MAX_COST_USD_ENV]: '-3'
      }).enabled
    ).toBe(false)
    expect(
      readDispatchUsageCutoffConfig({
        [DISPATCH_MAX_COST_USD_ENV]: '1.5',
        [DISPATCH_USAGE_CUTOFF_POLL_MS_ENV]: '10'
      })
    ).toEqual({ maxTokens: null, maxCostUsd: 1.5, pollMs: 5_000, enabled: true })
  })
})

describe('readRunningWorkerDispatchesForUsageCutoff', () => {
  it('lists only running local workers on the reader thread, reading dispatched_at as UTC', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'orca-usage-cutoff-'))
    dirs.push(dir)
    const filename = path.join(dir, 'orchestration.db')
    const db = openDb(filename)
    const local = runningDispatch(db, { agent: 'codex' })
    db.db
      .prepare(`UPDATE dispatch_contexts SET dispatched_at = '2026-06-01 12:00:00' WHERE id = ?`)
      .run(local)
    const remote = runningDispatch(db)
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(JSON.stringify({ kind: 'ssh', targetId: 'host-a' }), remote)
    const stopping = runningDispatch(db)
    db.db
      .prepare(`UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?`)
      .run(stopping)

    const response = handleOrchestrationRead({
      id: 1,
      path: filename,
      read: 'runningWorkerDispatchesForUsageCutoff',
      args: {}
    })
    expect(response).toEqual({
      id: 1,
      ok: true,
      value: [
        {
          id: local,
          agent: 'codex',
          worktreeId: 'wt-1',
          orcaSessionId: null,
          startedAt: Date.parse('2026-06-01T12:00:00Z')
        }
      ]
    })
  })
})

describe('runWorkerDispatchUsageCutoffPass', () => {
  it('halts a worker over a threshold, never on unmeasured or failed reads', async () => {
    const db = openDb()
    const id = runningDispatch(db)
    const halt = vi.fn()
    const pass = (read: () => Promise<AutomationRunUsage | null>, config = tokens50k) =>
      runWorkerDispatchUsageCutoffPass(
        async () => readRunningWorkerDispatchesForUsageCutoff(db),
        config,
        read,
        halt
      )

    await pass(async () => usage({ totalTokens: 10_000 }))
    await pass(async () => usage({ status: 'unavailable', totalTokens: 90_000 }))
    await pass(async () => null)
    await pass(() => Promise.reject(new Error('scan failed')))
    await pass(async () => usage({ totalTokens: 90_000 }), readDispatchUsageCutoffConfig({}))
    expect(halt).not.toHaveBeenCalled()

    await pass(async () => usage({ totalTokens: 60_000 }))
    await pass(async () => usage({ estimatedCostUsd: 3 }), {
      ...tokens50k,
      maxTokens: null,
      maxCostUsd: 2
    })
    expect(halt.mock.calls).toEqual([
      [id, 'max_tokens'],
      [id, 'max_cost']
    ])
  })
})
