import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import { resolveAutomationRunUsage } from '../../../../claude-usage/claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState } from '../../../../claude-usage/types'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readRunningWorkerDispatchesForUsageCutoff } from '../../db/worker-dispatch/running-worker-dispatches-read'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../db/reader-worker/orchestration-reader-entry'
import { createWorkerReleaseFixture } from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { readRunningDispatchUsage, stopWorkerOverUsage } from './worker-dispatch-usage-cutoff-host'
import {
  DISPATCH_MAX_COST_USD_ENV,
  DISPATCH_MAX_TOKENS_ENV,
  DISPATCH_USAGE_CUTOFF_POLL_MS_ENV,
  readDispatchUsageCutoffConfig,
  runWorkerDispatchUsageCutoffPass,
  watchWorkerDispatchUsageCutoff,
  type DispatchUsageCutoffConfig
} from './worker-dispatch-usage-cutoff'

const dbs: OrchestrationDb[] = []
const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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
  it('is off unless a positive threshold is set, and bounds the poll interval', () => {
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
    // Node runs a longer timer after 1 ms.
    expect(
      readDispatchUsageCutoffConfig({ [DISPATCH_USAGE_CUTOFF_POLL_MS_ENV]: '99999999999' }).pollMs
    ).toBe(2_147_483_647)
  })
})

describe('readRunningWorkerDispatchesForUsageCutoff', () => {
  it('lists only running local workers on the reader thread, reading dispatched_at as UTC', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'orca-usage-cutoff-'))
    dirs.push(dir)
    const filename = path.join(dir, 'orchestration.db')
    const db = openDb(filename)
    const local = runningDispatch(db, {
      agent: null,
      launch: { effective: { agent: 'codex', model: null, effort: null } }
    })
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
          terminalHandle: null,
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

describe('watchWorkerDispatchUsageCutoff', () => {
  it('halts nothing once stopped, even when a usage read was in flight', async () => {
    vi.useFakeTimers()
    const read = Promise.withResolvers<AutomationRunUsage>()
    const readUsage = vi.fn(() => read.promise)
    const halt = vi.fn()
    const stop = watchWorkerDispatchUsageCutoff({
      listRunning: async () => [
        {
          id: 'dispatch-1',
          agent: 'claude',
          worktreeId: 'wt-1',
          orcaSessionId: null,
          terminalHandle: null,
          startedAt: 0
        }
      ],
      readUsage,
      halt,
      readConfig: () => tokens50k
    })
    await vi.advanceTimersByTimeAsync(tokens50k.pollMs)
    expect(readUsage).toHaveBeenCalledOnce()

    stop()
    read.resolve(usage({ totalTokens: 90_000 }))
    await vi.advanceTimersByTimeAsync(tokens50k.pollMs)
    expect(halt).not.toHaveBeenCalled()
  })
})

describe('readRunningDispatchUsage', () => {
  it("measures only the session the worker's own terminal reported", async () => {
    const { runtime, db } = createWorkerReleaseFixture()
    dbs.push(db)
    const getAutomationRunUsage = vi.fn(async () => usage({ totalTokens: 90_000 }))
    const read = () =>
      readRunningDispatchUsage(
        runtime,
        { claude: { getAutomationRunUsage }, codex: { getAutomationRunUsage } },
        {
          id: 'dispatch-1',
          agent: 'claude',
          worktreeId: 'wt-1',
          orcaSessionId: null,
          terminalHandle: 'term_worker',
          startedAt: 1_000
        }
      )
    const report = (agent: 'claude' | 'codex') =>
      vi.mocked(runtime.parts.workers.getExactWorkerProviderSession).mockReturnValue({
        paneKey: 'pane',
        processIncarnation: 'process',
        agent,
        providerSession: { key: 'session_id', id: `${agent}-session` },
        observedAt: 2_000
      })

    await expect(read()).resolves.toBeNull()
    report('codex')
    await expect(read()).resolves.toBeNull()
    expect(getAutomationRunUsage).not.toHaveBeenCalled()

    report('claude')
    await expect(read()).resolves.toMatchObject({ totalTokens: 90_000 })
    expect(getAutomationRunUsage).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: 'claude-session', startedAt: 1_000 })
    )
  })

  it('leaves a session an earlier Dispatch began unmeasured', async () => {
    const { runtime, db } = createWorkerReleaseFixture()
    dbs.push(db)
    vi.mocked(runtime.parts.workers.getExactWorkerProviderSession).mockReturnValue({
      paneKey: 'pane',
      processIncarnation: 'process',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'reused-session' },
      observedAt: Date.parse('2026-06-01T12:05:00Z')
    })
    const state: ClaudeUsagePersistedState = {
      schemaVersion: 1,
      worktreeFingerprint: null,
      processedFiles: [],
      dailyAggregates: [],
      scanState: {
        enabled: true,
        lastScanStartedAt: null,
        lastScanCompletedAt: null,
        lastScanError: null
      },
      sessions: [
        {
          sessionId: 'reused-session',
          firstTimestamp: '2026-06-01T11:59:00Z',
          lastTimestamp: '2026-06-01T12:05:00Z',
          model: null,
          lastCwd: null,
          lastGitBranch: null,
          primaryWorktreeId: 'wt-1',
          primaryRepoId: null,
          turnCount: 2,
          totalInputTokens: 90_000,
          totalOutputTokens: 0,
          totalCacheReadTokens: 0,
          totalCacheWriteTokens: 0,
          totalCacheWrite1hTokens: 0,
          locationBreakdown: [
            {
              locationKey: 'wt-1',
              projectLabel: 'project',
              repoId: null,
              worktreeId: 'wt-1',
              turnCount: 2,
              inputTokens: 90_000,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              cacheWrite1hTokens: 0
            }
          ]
        }
      ]
    }
    const claude = {
      getAutomationRunUsage: (input: AutomationUsageInput) =>
        resolveAutomationRunUsage(input, {
          getState: () => state,
          refresh: async () => ({ lastScanError: null }),
          isScanning: () => false
        })
    }
    const readFrom = (startedAt: string) =>
      readRunningDispatchUsage(
        runtime,
        { claude, codex: null },
        {
          id: 'dispatch-1',
          agent: 'claude',
          worktreeId: 'wt-1',
          orcaSessionId: null,
          terminalHandle: 'term_worker',
          startedAt: Date.parse(startedAt)
        }
      )

    await expect(readFrom('2026-06-01T12:00:00Z')).resolves.toMatchObject({
      status: 'unavailable',
      totalTokens: null
    })
    await expect(readFrom('2026-06-01T11:58:00Z')).resolves.toMatchObject({
      status: 'known',
      totalTokens: 90_000
    })
  })
})

describe('stopWorkerOverUsage', () => {
  async function startWorker() {
    const fixture = createWorkerReleaseFixture()
    dbs.push(fixture.db)
    const { dispatchId } = await fixture.startWorker()
    return {
      ...fixture,
      dispatchId,
      worker: () => fixture.db.workerDispatches.getWorkerDispatch(dispatchId)
    }
  }

  it('names the cap on a proven stop', async () => {
    const { runtime, dispatchId, worker } = await startWorker()
    await stopWorkerOverUsage(runtime, dispatchId, 'max_tokens')
    expect(worker()).toMatchObject({
      state: 'stopped',
      last_error: 'usage_kill_switch:max_tokens'
    })
  })

  it('keeps the diagnostic of a stop it could not prove', async () => {
    const { runtime, dispatchId, worker } = await startWorker()
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockRejectedValue(new Error('close refused'))
    await stopWorkerOverUsage(runtime, dispatchId, 'max_tokens')
    expect(worker()).toMatchObject({ state: 'stop_unknown', last_error: 'close refused' })
  })

  it('does not claim a stop someone else began while usage was read', async () => {
    const { runtime, call, dispatchId, worker } = await startWorker()
    const userStop = call('orchestration.workerStop', { dispatch: dispatchId })
    await stopWorkerOverUsage(runtime, dispatchId, 'max_tokens')
    await userStop
    expect(worker()).toMatchObject({ state: 'stopped', last_error: null })
  })
})
