import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import { resolveAutomationRunUsage } from '../../../../claude-usage/claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState, ClaudeUsageSession } from '../../../../claude-usage/types'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  readRunningWorkerDispatchesForUsageCutoff,
  type RunningWorkerDispatchForCutoff
} from '../../db/worker-dispatch/running-worker-dispatches-read'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { Store } from '../../../../persistence/loading-store/store'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { startOrcadSchedulers } from '../../../../orcad/host-runtime/orcad-schedulers'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../db/reader-worker/orchestration-reader-entry'
import {
  createWorkerReleaseFixture,
  deferred,
  workerIncarnation,
  workerPaneKey
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { observeTerminalWorkerExit } from '../lifecycle/worker-exit-observation'
import {
  hostWorkerDispatchUsageCutoff,
  readRunningDispatchUsage,
  stopWorkerOverUsage
} from './worker-dispatch-usage-cutoff-host'
import {
  DISPATCH_MAX_COST_USD_ENV,
  DISPATCH_MAX_TOKENS_ENV,
  DISPATCH_USAGE_CUTOFF_POLL_MS_ENV,
  readDispatchUsageCutoffConfig,
  runWorkerDispatchUsageCutoffPass,
  watchWorkerDispatchUsageCutoff,
  type DispatchUsageCutoffConfig
} from './worker-dispatch-usage-cutoff'

vi.mock('../../../../orcad/host-runtime/orcad-automations', () => ({
  startOrcadAutomations: vi.fn(),
  orcadHasEnabledAutomation: () => false,
  isOrcadAutomationRunning: () => false
}))
vi.mock('../../../../workspaces/cleanup/workspace-cleanup-runner-startup', () => ({
  startWorkspaceCleanupRunner: vi.fn()
}))
vi.mock('../../../construction/runtime-agent-cli-auto-update', () => ({
  agentCliAutoUpdate: () => ({ activate: () => {} }),
  disposeAgentCliAutoUpdate: () => {}
}))

const dbs: OrchestrationDb[] = []
const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setStructuredAgentSessionHost(null)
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

function watched(
  overrides: Partial<RunningWorkerDispatchForCutoff> = {}
): RunningWorkerDispatchForCutoff {
  return {
    id: 'dispatch-1',
    agent: 'claude',
    orcaSessionId: null,
    terminalHandle: 'term_worker',
    startedAt: 0,
    stopUnproven: false,
    ...overrides
  }
}

function reportSession(runtime: OrcaRuntimeService, agent: 'claude' | 'codex', id: string): void {
  vi.mocked(runtime.parts.workers.getExactWorkerProviderSession).mockReturnValue({
    paneKey: 'pane',
    processIncarnation: 'process',
    agent,
    providerSession: { key: 'session_id', id },
    observedAt: 2_000
  })
}

function claudeSession(
  sessionId: string,
  tokensByWorktree: Record<string, number>
): ClaudeUsageSession {
  return {
    sessionId,
    firstTimestamp: '2026-06-01T11:59:00Z',
    lastTimestamp: '2026-06-01T12:05:00Z',
    model: null,
    lastCwd: null,
    lastGitBranch: null,
    primaryWorktreeId: 'wt-1',
    primaryRepoId: null,
    turnCount: 2,
    totalInputTokens: Object.values(tokensByWorktree).reduce((sum, tokens) => sum + tokens, 0),
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalCacheWrite1hTokens: 0,
    locationBreakdown: Object.entries(tokensByWorktree).map(([worktreeId, inputTokens]) => ({
      locationKey: worktreeId,
      projectLabel: 'project',
      repoId: null,
      worktreeId,
      turnCount: 1,
      inputTokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0
    }))
  }
}

function claudeUsageState(sessions: ClaudeUsageSession[]): ClaudeUsagePersistedState {
  return {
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
    sessions
  }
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
  it('lists only local workers running or left by an unproven cutoff stop, reading dispatched_at as UTC', () => {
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
    const [cutoffStop, userStop] = [runningDispatch(db), runningDispatch(db)]
    for (const id of [cutoffStop, userStop]) {
      db.workerStops.beginWorkerStop(id, 'epoch')
      db.workerStops.markWorkerStopUnknown(id, 'close refused')
    }
    db.workerStops.namePendingWorkerStop(cutoffStop, 'usage_kill_switch:max_tokens')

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
          orcaSessionId: null,
          terminalHandle: null,
          startedAt: Date.parse('2026-06-01T12:00:00Z'),
          stopUnproven: false
        },
        expect.objectContaining({ id: cutoffStop, stopUnproven: true })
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
    expect(halt.mock.calls.map(([dispatch, reason]) => [dispatch.id, reason])).toEqual([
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
      listRunning: async () => [watched({ terminalHandle: null })],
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
        watched({ startedAt: 1_000 }),
        2_000
      )

    await expect(read()).resolves.toBeNull()
    reportSession(runtime, 'codex', 'codex-session')
    await expect(read()).resolves.toBeNull()
    expect(getAutomationRunUsage).not.toHaveBeenCalled()

    reportSession(runtime, 'claude', 'claude-session')
    await expect(read()).resolves.toMatchObject({ totalTokens: 90_000 })
    expect(getAutomationRunUsage).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: 'claude-session', startedAt: 1_000 })
    )
  })

  it("follows a chat's /clear to the session running now", async () => {
    const { runtime, db } = createWorkerReleaseFixture()
    dbs.push(db)
    const chat = (nativeId: string, replacementSessionId?: string) => ({
      provider: 'claude',
      location: { executionHostId: 'local' },
      providerHandleChain: [{ handle: { nativeId } }],
      ...(replacementSessionId
        ? { conversationCommand: { command: 'clear', phase: 'committed', replacementSessionId } }
        : {})
    })
    const records = new Map([
      ['chat', chat('before-clear', 'chat-2')],
      ['chat-2', chat('after-clear')]
    ])
    const host = { deps: { store: { getConversation: (id: string) => records.get(id) ?? null } } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage walk reads only these record fields.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const getAutomationRunUsage = vi.fn(async () => usage({}))
    await readRunningDispatchUsage(
      runtime,
      { claude: { getAutomationRunUsage }, codex: null },
      watched({ orcaSessionId: 'chat' }),
      1_000
    )
    expect(getAutomationRunUsage).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: 'after-clear' })
    )
  })

  it('measures the whole session in every folder, and none that an earlier Dispatch began', async () => {
    const { runtime, db } = createWorkerReleaseFixture()
    dbs.push(db)
    reportSession(runtime, 'claude', 'worker-session')
    const state = claudeUsageState([
      claudeSession('worker-session', { 'wt-1': 10_000, 'wt-2': 80_000 }),
      claudeSession('other-session', { 'wt-1': 500_000 })
    ])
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
        watched({ startedAt: Date.parse(startedAt) }),
        Date.parse('2026-06-01T12:06:00Z')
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

describe('a pass over several workers', () => {
  it('scans once for all workers of a provider', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-06-01T12:06:00Z') })
    const { runtime, db } = createWorkerReleaseFixture()
    dbs.push(db)
    vi.mocked(runtime.parts.workers.getExactWorkerProviderSession).mockImplementation((handle) => ({
      paneKey: 'pane',
      processIncarnation: 'process',
      agent: 'claude',
      providerSession: { key: 'session_id', id: `session-${handle}` },
      observedAt: 2_000
    }))
    const handles = ['one', 'two', 'three']
    const state = claudeUsageState(
      handles.map((handle) => claudeSession(`session-${handle}`, { 'wt-1': 90_000 }))
    )
    const forcedScans = vi.fn()
    const refresh = async (force: boolean) => {
      if (force) {
        forcedScans()
        state.scanState.lastScanStartedAt = Date.now()
        await vi.advanceTimersByTimeAsync(20)
        state.scanState.lastScanCompletedAt = Date.now()
      }
      await vi.advanceTimersByTimeAsync(5)
      return { lastScanError: null }
    }
    const claude = {
      getAutomationRunUsage: (input: AutomationUsageInput) =>
        resolveAutomationRunUsage(input, {
          getState: () => state,
          refresh,
          isScanning: () => false
        })
    }
    const halt = vi.fn()
    const pass = () =>
      runWorkerDispatchUsageCutoffPass(
        async () => handles.map((id) => watched({ id, terminalHandle: id, startedAt: 1_000 })),
        tokens50k,
        (dispatch, measuredAt) =>
          readRunningDispatchUsage(runtime, { claude, codex: null }, dispatch, measuredAt),
        halt
      )

    await pass()
    expect(halt.mock.calls.map(([dispatch]) => dispatch.id)).toEqual(handles)
    expect(forcedScans).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5_000)
    await pass()
    expect(forcedScans).toHaveBeenCalledTimes(2)
  })
})

describe('stopWorkerOverUsage', () => {
  async function startWorker() {
    const fixture = createWorkerReleaseFixture()
    dbs.push(fixture.db)
    const { dispatchId } = await fixture.startWorker()
    reportSession(fixture.runtime, 'codex', 'measured-session')
    const exits = (db = fixture.db, runtimeId = fixture.runtime.parts.host.getRuntimeId()) =>
      observeTerminalWorkerExit(
        db,
        runtimeId,
        {
          handle: 'term_worker',
          paneKey: workerPaneKey,
          processIncarnation: workerIncarnation,
          error: 'exited',
          options: { workerProcessExited: true },
          processExited: true,
          processDeathCertified: true,
          gone: { reason: 'exited', lastOutput: undefined }
        },
        { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
      )
    /** The stores as the next Orca process finds them. */
    const reopen = () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'orca-usage-cutoff-'))
      dirs.push(dir)
      const filename = path.join(dir, 'orchestration.db')
      fixture.db.db.prepare('VACUUM INTO ?').run(filename)
      return openDb(filename)
    }
    return {
      ...fixture,
      dispatchId,
      exits,
      reopen,
      halt: () =>
        stopWorkerOverUsage(
          fixture.runtime,
          watched({ id: dispatchId, agent: 'codex' }),
          'max_tokens',
          'measured-session'
        ),
      worker: () => fixture.db.workerDispatches.getWorkerDispatch(dispatchId)
    }
  }

  it('names the cap on a proven stop', async () => {
    const { halt, worker } = await startWorker()
    await halt()
    expect(worker()).toMatchObject({
      state: 'stopped',
      last_error: 'usage_kill_switch:max_tokens'
    })
  })

  it('keeps the diagnostic of a stop it could not prove, then names the cap once it is', async () => {
    const { runtime, exits, halt, worker } = await startWorker()
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockRejectedValue(new Error('close refused'))
    await halt()
    expect(worker()).toMatchObject({ state: 'stop_unknown', last_error: 'close refused' })
    exits()
    expect(worker()).toMatchObject({
      state: 'stopped',
      last_error: 'usage_kill_switch:max_tokens'
    })
  })

  it('still names the cap when the exit that proves its stop comes after a restart', async () => {
    const { runtime, dispatchId, exits, halt, reopen } = await startWorker()
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockRejectedValue(new Error('close refused'))
    await halt()
    const db = reopen()
    const worker = () => db.workerDispatches.getWorkerDispatch(dispatchId)
    expect(worker()).toMatchObject({ state: 'stop_unknown', last_error: 'close refused' })
    exits(db, 'next-runtime')
    expect(worker()).toMatchObject({
      state: 'stopped',
      last_error: 'usage_kill_switch:max_tokens'
    })
  })

  it('names a stop a restart cut short, unless someone else then stopped the worker', async () => {
    const { runtime, dispatchId, exits, halt, reopen } = await startWorker()
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockReturnValue(new Promise(() => {}))
    void halt()
    const [untouched, stoppedAgain] = [reopen(), reopen()]
    stoppedAgain.workerStops.beginWorkerStop(dispatchId, 'next-runtime')
    const lastErrors = [untouched, stoppedAgain].map((db) => {
      exits(db, 'next-runtime')
      return db.workerDispatches.getWorkerDispatch(dispatchId)
    })
    expect(lastErrors).toMatchObject([
      { state: 'stopped', last_error: 'usage_kill_switch:max_tokens' },
      { state: 'stopped', last_error: null }
    ])
  })

  it('never names a stop someone else began, even one proven later', async () => {
    const { runtime, call, dispatchId, exits, halt, worker } = await startWorker()
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockRejectedValue(new Error('close refused'))
    const userStop = call('orchestration.workerStop', { dispatch: dispatchId })
    await halt()
    await userStop
    exits()
    expect(worker()).toMatchObject({ state: 'stopped', last_error: null })
  })

  it('does not carry its reason to a later stop of a worker that ran on', async () => {
    const { runtime, db, call, dispatchId, halt, worker } = await startWorker()
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockRejectedValueOnce(
      new Error('close refused')
    )
    await halt()
    db.db
      .prepare(`UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?`)
      .run(dispatchId)
    await call('orchestration.workerStop', { dispatch: dispatchId })
    expect(worker()).toMatchObject({ state: 'stopped', last_error: null })
  })

  it('does not claim a stop someone else began while usage was read', async () => {
    const { call, dispatchId, halt, worker } = await startWorker()
    const userStop = call('orchestration.workerStop', { dispatch: dispatchId })
    await halt()
    await userStop
    expect(worker()).toMatchObject({ state: 'stopped', last_error: null })
  })

  it('spares a worker that moved to a new session while the old one was measured', async () => {
    const { runtime, halt, worker } = await startWorker()
    reportSession(runtime, 'codex', 'session-after-clear')
    await halt()
    expect(worker()).toMatchObject({ state: 'ready', last_error: null })
  })
})

describe('a cutoff stop whose terminal close failed', () => {
  async function overLimitWorker() {
    const { runtime, db, startWorker } = createWorkerReleaseFixture()
    dbs.push(db)
    const { dispatchId } = await startWorker()
    reportSession(runtime, 'codex', 'measured-session')
    vi.useFakeTimers()
    vi.stubEnv(DISPATCH_MAX_TOKENS_ENV, '50000')
    vi.stubEnv(DISPATCH_USAGE_CUTOFF_POLL_MS_ENV, '5000')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // The reader thread opens files only; this database is in memory.
    vi.spyOn(orchestrationReader(), 'read').mockImplementation(async () =>
      readRunningWorkerDispatchesForUsageCutoff(db)
    )
    const getAutomationRunUsage = vi.fn(async () =>
      usage({ totalTokens: 90_000, providerSessionId: 'measured-session' })
    )
    const close = vi.mocked(runtime.parts.tabClose.closeTerminal)
    close.mockRejectedValue(new Error('close refused'))
    const stopWatching = hostWorkerDispatchUsageCutoff(runtime, {
      claude: null,
      codex: { getAutomationRunUsage }
    })
    return {
      runtime,
      db,
      dispatchId,
      close,
      getAutomationRunUsage,
      stopWatching,
      worker: () => db.workerDispatches.getWorkerDispatch(dispatchId)
    }
  }

  it('is retried at each check until proven, and still names the cap', async () => {
    const { close, stopWatching, worker } = await overLimitWorker()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(worker()).toMatchObject({ state: 'stop_unknown', last_error: 'close refused' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(worker()?.state).toBe('stop_unknown')

    close.mockResolvedValue({ handle: 'term_worker', tabId: 'tab-worker', ptyKilled: true })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(worker()).toMatchObject({
      state: 'stopped',
      last_error: 'usage_kill_switch:max_tokens'
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(close).toHaveBeenCalledTimes(3)
    stopWatching()
  })

  it('is given up after five retries', async () => {
    const { close, stopWatching, worker } = await overLimitWorker()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(close).toHaveBeenCalledTimes(6)
    expect(worker()).toMatchObject({ state: 'stop_unknown', last_error: 'close refused' })
    stopWatching()
  })

  it('keeps its five retries while the stop still waits for a helper', async () => {
    const { runtime, db, dispatchId, close, stopWatching, worker } = await overLimitWorker()
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'help' })
    const { dispatch: helper } = db.workerStarts.createStartingWorkerDispatch({
      creator: {
        kind: 'session',
        orcaSessionId: createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
      },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {}
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: helper.id,
      handle: 'term_helper',
      paneKey: 'tab_helper:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      processIncarnation: 'pty-helper:22222222-2222-4222-8222-222222222222',
      worktreeId: 'repo::worktree',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      setupState: 'succeeded',
      effects: [],
      terminalOwnership: 'created'
    })
    db.workerDispatches.markWorkerDispatchReady(helper.id)
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
      .run(dispatchId, helper.id)
    const helperStop = deferred<never>()
    const showTerminal = vi.mocked(runtime.parts.queries.showTerminal)
    const show = showTerminal.getMockImplementation()
    showTerminal.mockImplementation((handle) =>
      handle === 'term_helper' || !show ? helperStop.promise : show(handle)
    )

    await vi.advanceTimersByTimeAsync(45_000)
    expect(close).toHaveBeenCalledTimes(1)

    helperStop.reject(new Error('terminal_handle_stale'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(close).toHaveBeenCalledTimes(2)
    expect(worker()?.state).toBe('stop_unknown')
    stopWatching()
  })

  it('is not retried while the worker is not measured over its limit', async () => {
    const { close, getAutomationRunUsage, stopWatching } = await overLimitWorker()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(close).toHaveBeenCalledTimes(1)
    getAutomationRunUsage.mockResolvedValue(
      usage({ totalTokens: 10_000, providerSessionId: 'measured-session' })
    )
    await vi.advanceTimersByTimeAsync(20_000)
    expect(close).toHaveBeenCalledTimes(1)
    stopWatching()
  })
})

describe('armWorkerDispatchUsageCutoff', () => {
  function headlessHost() {
    vi.useFakeTimers()
    vi.stubEnv(DISPATCH_MAX_TOKENS_ENV, '50000')
    vi.stubEnv(DISPATCH_USAGE_CUTOFF_POLL_MS_ENV, '5000')
    const { runtime, db } = createWorkerReleaseFixture()
    dbs.push(db)
    reportSession(runtime, 'claude', 'claude-session')
    vi.spyOn(orchestrationReader(), 'read').mockResolvedValue([watched()])
    const getAutomationRunUsage = vi.fn(async () => usage({ totalTokens: 10_000 }))
    const cleanups: (() => void)[] = []
    const start = async () => {
      startOrcadSchedulers(
        runtime,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with its services mocked, startup only collects metadata from the store.
        { parts: { metadata: { gcStaleWorktreeMeta: async () => {} } } } as unknown as Store,
        { claudeUsage: { getAutomationRunUsage }, codexUsage: { getAutomationRunUsage } },
        (cleanup) => cleanups.push(cleanup)
      )
      await vi.dynamicImportSettled()
      // The start only asked whether tracking is on.
      getAutomationRunUsage.mockClear()
    }
    return { start, cleanups, getAutomationRunUsage }
  }

  it('watches workers of a headless host until its cleanup', async () => {
    const { start, cleanups, getAutomationRunUsage } = headlessHost()
    await start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getAutomationRunUsage).toHaveBeenCalledTimes(1)

    cleanups.forEach((cleanup) => cleanup())
    await vi.advanceTimersByTimeAsync(20_000)
    expect(getAutomationRunUsage).toHaveBeenCalledTimes(1)
  })

  it('warns once per provider whose tracking is off, and follows it being turned on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { start, cleanups, getAutomationRunUsage } = headlessHost()
    getAutomationRunUsage.mockResolvedValue(
      usage({ status: 'unavailable', unavailableReason: 'usage_not_enabled' })
    )
    await start()
    await vi.advanceTimersByTimeAsync(20_000)
    const warnings = warn.mock.calls.map(([message]) => String(message))
    expect(warnings).toEqual([
      expect.stringContaining('Claude workers are not limited'),
      expect.stringContaining('Codex workers are not limited')
    ])

    getAutomationRunUsage.mockResolvedValue(usage({ totalTokens: 10_000 }))
    getAutomationRunUsage.mockClear()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getAutomationRunUsage).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(2)
    cleanups.forEach((cleanup) => cleanup())
  })

  it('keeps one watcher when armed twice', async () => {
    const { start, cleanups, getAutomationRunUsage } = headlessHost()
    await start()
    await start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getAutomationRunUsage).toHaveBeenCalledTimes(1)
    cleanups.forEach((cleanup) => cleanup())
  })
})
