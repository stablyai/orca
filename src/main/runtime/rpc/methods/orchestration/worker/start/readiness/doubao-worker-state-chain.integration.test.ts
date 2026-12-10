// Doubao state-chain integration: the production persistence + settlement + recovery machinery
// around a doubao worker dispatch (owner item 21, review round 2, blocker 2). Real OrchestrationDb
// in a temp dir; the launch/delivery layer below this (real PS → production adapter → fake CLI,
// verbatim bytes) is covered by doubao-env-carrier-worker.integration.test.ts under
// src/shared/agent-launch/startup/.
// Covered here, with production entry points only:
//   1. a legal starting Dispatch carrying agent 'doubao' settles ready (stage agent_readiness,
//      hand-over fires once, the readiness wait is asked for the doubao agent);
//   2. a doubao start whose agent never becomes ready fails through the production deadline path,
//      binding the terminal it created so worker-release can close it;
//   3. attempt outcome projection over recorded facts on that dispatch: an accepted worker report
//      lands succeeded; an additive unknown fact lands outcome_unknown; a finished process turn
//      without a report lands finished_unverified; a fresh live process lands in_progress;
//   4. retry launch defaults rehydrate agent 'doubao' from the prior Dispatch's start_options
//      (the production recovery entry).
// Marker-screen modules are mocked exactly like worker-start-background-readiness.test.ts: the
// screen/report layer is codex-specific coverage there, and the readiness-wait boundary is what
// the launch-layer test drives with real processes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import '../../../../../../orchestration/db/contract-constants'
import '../../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../../orchestration/db/attempt-outcome-projection'
import '../../../../../../orchestration/db/attempt-observation-store'
import { projectAttemptOutcome } from '../../../../../../orchestration/db/attempt-outcome-projection'
import type { AttemptOutcomeProjection } from '../../../../../../orchestration/db/attempt-observation-types'
import {
  awaitWorkerAgentInBackground,
  type AwaitingWorkerStart
} from './worker-start-background-readiness'
import { withRetryWorkerLaunchDefaults } from '../worker-retry-launch-defaults'
import type { WorkerStartInput } from '../worker-start-input'
import { WORKER_AWAITING_AGENT_STAGE } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'

vi.mock('../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report', () => ({
  reportBlockedWorkerStart: vi.fn(async () => {}),
  reportNeverReadyWorkerStart: vi.fn(),
  readWorkerStartScreen: vi.fn(async () => '')
}))
vi.mock('../../../../../../terminal/wait/launched-agent-composer-readiness', () => ({
  freshLaunchPtyId: () => null,
  waitForWorkerAgentReady: vi.fn(async () => ({ satisfied: true }))
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const SETUP: AwaitingWorkerStart['setup'] = {
  requested: 'not_applicable',
  effective: 'not_applicable',
  source: 'none',
  hookFound: false,
  startupPolicy: 'start-immediately',
  state: 'not_applicable'
}

const DOUBAO_START_OPTIONS = { agent: 'doubao' }

/** A pane whose terminal never emits: the wait answers through waitForWorkerAgentReady. */
function quietPane(args?: {
  /** When set, the launch liveness verdict stays silent and the exit wait follows production
   *  timeout semantics, as a local-provider PTY does when no sweep ever marks it live: the
   *  probe reads the surviving terminal as live and the start hands over. */
  carriedSilentLiveness?: boolean
  /** When set, the terminal handle is stale: every exit wait rejects without a timeout, so no
   *  probe can ever prove life and only the deadline can end the wait. */
  carriedStaleHandle?: boolean
}) {
  const runtime = {
    getTerminalPtyIdForHandle: () => 'pty-1',
    ...(args?.carriedSilentLiveness || args?.carriedStaleHandle
      ? { getPtyLivenessVerdict: () => null }
      : {}),
    subscribeToTerminalData: () => () => {},
    waitForTerminal: (
      _handle: string,
      options: { condition: string; timeoutMs?: number; signal?: AbortSignal }
    ) => {
      if (options.condition !== 'exit') {
        return Promise.resolve({ satisfied: false, blockedReason: 'agent-starting' })
      }
      if (args?.carriedStaleHandle) {
        return Promise.reject(new Error('terminal handle is not open'))
      }
      if (!args?.carriedSilentLiveness) {
        return new Promise(() => {})
      }
      return new Promise((_, reject) => {
        const abort = (): void => reject(new Error('request_aborted'))
        options.signal?.addEventListener('abort', abort, { once: true })
        setTimeout(() => {
          options.signal?.removeEventListener('abort', abort)
          reject(new Error('timeout'))
        }, options.timeoutMs ?? 500)
      })
    },
    notifyMessageArrived: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
  return runtime as unknown as OrcaRuntimeService
}

/** A real Dispatch whose created terminal is in its custody, as placement leaves it, carrying
 * agent 'doubao' in its recorded start options. */
function doubaoStartingDispatch() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-doubao-state-chain-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runId = db.createRun({
    objective: 'doubao state chain',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const task = db.createTask({ runId, spec: 'doubao worker task' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: DOUBAO_START_OPTIONS
  })
  const identity = {
    handle: 'term_doubao_1',
    paneKey: 'tab_1:leaf',
    processIncarnation: 'pty-live:44444444-4444-4444-8444-444444444444'
  }
  db.recordCreatedWorkerTerminalCustody({
    dispatchId: dispatch.id,
    ...identity,
    worktreeId: 'wt-1'
  })
  const bindTerminal = () =>
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      ...identity,
      processIncarnation: identity.processIncarnation,
      worktreeId: 'wt-1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
  return { db, runId, taskId: task.id, dispatchId: dispatch.id, identity, bindTerminal }
}

function doubaoBackgroundStart(args: {
  db: OrchestrationDb
  dispatchId: string
  identity: { handle: string }
  bindTerminal: () => void
  handOver: AwaitingWorkerStart['handOver']
  fail: AwaitingWorkerStart['fail']
  blockedReason?: AwaitingWorkerStart['blockedReason']
  promptCarried?: boolean
  carriedSilentLiveness?: boolean
  carriedStaleHandle?: boolean
}) {
  awaitWorkerAgentInBackground({
    runtime: quietPane(
      args.carriedStaleHandle
        ? { carriedStaleHandle: true }
        : args.carriedSilentLiveness
          ? { carriedSilentLiveness: true }
          : undefined
    ),
    db: args.db,
    dispatchId: args.dispatchId,
    terminalHandle: args.identity.handle,
    readiness: {
      agent: 'doubao',
      reusesTerminal: false,
      ...(args.promptCarried ? { promptCarried: true } : {})
    },
    setup: SETUP,
    launchedAt: Date.now(),
    ...(args.blockedReason ? { blockedReason: args.blockedReason } : {}),
    handOver: args.handOver,
    bindTerminal: args.bindTerminal,
    fail: args.fail
  })
}

describe('doubao worker dispatch state chain (production persistence + settlement + recovery)', () => {
  it('settles a ready doubao start: awaiting stage, readiness wait asked for doubao, hand-over once', async () => {
    const { db, dispatchId, identity, bindTerminal } = doubaoStartingDispatch()
    const handOver = vi.fn(async () => {})
    const fail = vi.fn(async () => {})
    doubaoBackgroundStart({ db, dispatchId, identity, bindTerminal, handOver, fail })
    // The start is live in the waiting stage the moment the call returns.
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'starting',
      stage: WORKER_AWAITING_AGENT_STAGE
    })
    // Let the background wait run to its verdict (real timers; the mocked readiness resolves).
    await vi.waitFor(() => expect(handOver).toHaveBeenCalledTimes(1))
    expect(fail).not.toHaveBeenCalled()
    // The wait was asked for the doubao agent, and the settlement landed its stage.
    const { waitForWorkerAgentReady } = await import(
      '../../../../../../terminal/wait/launched-agent-composer-readiness'
    )
    expect(waitForWorkerAgentReady).toHaveBeenCalledWith(
      expect.anything(),
      identity.handle,
      expect.objectContaining({ agent: 'doubao' })
    )
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({ stage: 'agent_readiness' })
  })

  it('fails a doubao start whose agent never becomes ready, leaving its created terminal bound', async () => {
    vi.useFakeTimers()
    const { waitForWorkerAgentReady } = await import(
      '../../../../../../terminal/wait/launched-agent-composer-readiness'
    )
    vi.mocked(waitForWorkerAgentReady).mockImplementation(
      async () => ({ satisfied: false, blockedReason: 'codex-trust-workspace' }) as never
    )
    const { db, dispatchId, identity, bindTerminal } = doubaoStartingDispatch()
    const handOver = vi.fn(async () => {})
    const fail = vi.fn(async () => {})
    doubaoBackgroundStart({ db, dispatchId, identity, bindTerminal, handOver, fail })
    // Past the production deadline the start fails through failNeverReady: terminal bound, state failed.
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(handOver).not.toHaveBeenCalled()
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      agent_terminal_handle: identity.handle
    })
    expect(db.isDispatchProcessCurrent({ dispatchId, ...identity })).toBe(true)
  })

  it('fails a carried one-shot launch whose terminal handle went stale past the deadline (run10 regression: no silent stuck start)', async () => {
    vi.useFakeTimers()
    const { db, dispatchId, identity, bindTerminal } = doubaoStartingDispatch()
    const handOver = vi.fn(async () => {})
    const fail = vi.fn(async () => {})
    doubaoBackgroundStart({
      db,
      dispatchId,
      identity,
      bindTerminal,
      handOver,
      fail,
      promptCarried: true,
      carriedStaleHandle: true
    })
    // The carried lane must behave like the TUI lane's expiry: a spent clock fails the start
    // instead of leaving the dispatch at awaiting_agent forever (the run10-A defect).
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(handOver).not.toHaveBeenCalled()
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      agent_terminal_handle: identity.handle
    })
  })

  it('hands a carried one-shot over when its terminal exit wait proves it ran (silent verdict map, exited fallback)', async () => {
    const { db, dispatchId, identity, bindTerminal } = doubaoStartingDispatch()
    const handOver = vi.fn(async () => {})
    const fail = vi.fn(async () => {})
    doubaoBackgroundStart({
      db,
      dispatchId,
      identity,
      bindTerminal,
      handOver,
      fail,
      promptCarried: true,
      carriedSilentLiveness: true
    })
    await vi.waitFor(() => expect(handOver).toHaveBeenCalledTimes(1), { timeout: 20_000 })
    expect(fail).not.toHaveBeenCalled()
  })

  it('projects attempt outcomes over recorded facts on a doubao dispatch', () => {
    const { db, taskId, dispatchId } = doubaoStartingDispatch()
    const now = Date.now()
    const base = {
      dispatchId,
      authorityId: 'test-authority',
      authorityClock: 'home' as const,
      homeReceivedAt: now
    }
    // An accepted worker report is the strongest outcome evidence.
    db.recordAttemptObservation({
      ...base,
      id: 'obs-doubao-report-1',
      sequence: 1,
      facet: 'worker_report',
      payload: { status: 'accepted', outcome: 'succeeded' }
    })
    const facts = db.getAttemptObservationFacts(dispatchId)
    const projection: AttemptOutcomeProjection = projectAttemptOutcome({
      dispatchId,
      taskId,
      facts,
      authorityNow: { home: now }
    })
    expect(projection.outcome).toBe('succeeded')
    expect(projection.outcomeSource).toBe('worker_report')

    // Without a report, an additive unknown fact is the outcome of record.
    const unknownDb = doubaoStartingDispatch()
    unknownDb.db.recordAttemptObservation({
      dispatchId: unknownDb.dispatchId,
      authorityId: 'test-authority',
      authorityClock: 'home',
      homeReceivedAt: now,
      id: 'obs-doubao-unknown-1',
      sequence: 1,
      facet: 'outcome',
      payload: { outcome: 'outcome_unknown', reason: 'liveness lost before the turn ended' }
    })
    const unknownProjection = projectAttemptOutcome({
      dispatchId: unknownDb.dispatchId,
      taskId: unknownDb.taskId,
      facts: unknownDb.db.getAttemptObservationFacts(unknownDb.dispatchId),
      authorityNow: { home: now }
    })
    expect(unknownProjection.outcome).toBe('outcome_unknown')
    expect(unknownProjection.outcomeSource).toBe('additive_fact')

    // A finished process turn with no accepted report: finished, but unverified.
    const unverifiedDb = doubaoStartingDispatch()
    unverifiedDb.db.recordAttemptObservation({
      dispatchId: unverifiedDb.dispatchId,
      authorityId: 'test-authority',
      authorityClock: 'home',
      homeReceivedAt: now,
      id: 'obs-doubao-turn-1',
      sequence: 1,
      facet: 'process_turn',
      payload: { process: 'stopped', turn: 'finished' }
    })
    const unverifiedProjection = projectAttemptOutcome({
      dispatchId: unverifiedDb.dispatchId,
      taskId: unverifiedDb.taskId,
      facts: unverifiedDb.db.getAttemptObservationFacts(unverifiedDb.dispatchId),
      authorityNow: { home: now }
    })
    expect(unverifiedProjection.outcome).toBe('finished_unverified')
    expect(unverifiedProjection.outcomeSource).toBe('observation')

    // A fresh live process: still working.
    const liveDb = doubaoStartingDispatch()
    liveDb.db.recordAttemptObservation({
      dispatchId: liveDb.dispatchId,
      authorityId: 'test-authority',
      authorityClock: 'home',
      homeReceivedAt: now,
      id: 'obs-doubao-live-1',
      sequence: 1,
      facet: 'process_turn',
      payload: { process: 'running', turn: 'working' }
    })
    liveDb.db.recordAttemptObservation({
      dispatchId: liveDb.dispatchId,
      authorityId: 'test-authority',
      authorityClock: 'home',
      homeReceivedAt: now,
      id: 'obs-doubao-live-2',
      sequence: 2,
      facet: 'liveness',
      payload: { status: 'live', ptyIds: ['pty-1'] }
    })
    const liveProjection = projectAttemptOutcome({
      dispatchId: liveDb.dispatchId,
      taskId: liveDb.taskId,
      facts: liveDb.db.getAttemptObservationFacts(liveDb.dispatchId),
      authorityNow: { home: now }
    })
    expect(liveProjection.outcome).toBe('in_progress')
    expect(liveProjection.outcomeSource).toBe('observation')
  })

  it('rehydrates the doubao agent from a prior start_options via the production retry defaults', async () => {
    const { db, taskId, dispatchId } = doubaoStartingDispatch()
    // The workspace is chosen here; this test is about the inherited agent, and the retry
    // defaults now require a reusable workspace when none is passed.
    const params = await withRetryWorkerLaunchDefaults<
      Pick<WorkerStartInput, 'retryOf' | 'agent' | 'worktree'>
    >({}, db, taskId, {
      retryOf: dispatchId,
      worktree: 'current'
    })
    expect(params.agent).toBe('doubao')
    // A caller-named agent wins over the inherited one.
    const overridden = await withRetryWorkerLaunchDefaults<
      Pick<WorkerStartInput, 'retryOf' | 'agent' | 'worktree'>
    >({}, db, taskId, {
      retryOf: dispatchId,
      worktree: 'current',
      agent: 'codex'
    })
    expect(overridden.agent).toBe('codex')
  })
})
