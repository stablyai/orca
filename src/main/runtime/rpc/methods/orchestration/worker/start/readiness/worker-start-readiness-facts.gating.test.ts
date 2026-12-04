import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { WORKER_AWAITING_AGENT_STAGE } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import type { RuntimeTerminalWait } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { createWorkerLaunchReceipt } from '../launch/worker-launch-preferences'
import { handOverWhenReady } from './placed-worker-readiness'
import { awaitWorkerAgentInBackground } from './worker-start-background-readiness'
import { afterWorkerStartWait, cancelWorkerStartWait } from './worker-start-waits'

/** Pure DB + controllable fake runtime, no real process and no module mocks: the production
 *  waitForWorkerAgentReady (including its reused-terminal shortcut) and settleReadinessWait run
 *  against fakes that only replace the terminal transport.
 *
 *  Gating contract under test: the liveness (ready) fact is recorded only when the agent wait is
 *  satisfied. readinessStillPending's null also covers non-satisfied waits with no blockedReason —
 *  a reused pane whose agent already exited, or a lost race — and those must reach
 *  settleReadinessWait's failure path (which keeps the exited-process fact) instead of recording
 *  liveness for an agent that is not ready. All fact writes are best-effort: the fake runtime's
 *  getTerminalPtyIdForHandle throws runtime_unavailable like a bare-test runtime does, and no
 *  start path may let that escape. */

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  // FIFO: dispose in registration order; a cleanup's rejection fails the test, never silently
  // deleted evidence.
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

function tempDirectory(prefix: string): string {
  // The removal is registered by the caller AFTER the db close, so teardown stays FIFO
  // (connection released first, then the directory can go).
  return mkdtempSync(join(tmpdir(), prefix))
}

/** Registers the directory removal on the cleanup leash: Windows can still hold a just-closed
 *  sqlite dir briefly (Defender scanning), so EPERM is retried, then surfaced honestly. */
function registerDirectoryRemoval(directory: string): void {
  cleanups.push(async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        rmSync(directory, { recursive: true, force: true })
        return
      } catch (error) {
        if (attempt >= 12 || (error as NodeJS.ErrnoException).code !== 'EPERM') {
          throw error
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 400))
      }
    }
  })
}

const SETUP = {
  requested: 'not_applicable',
  effective: 'not_applicable',
  source: 'none',
  hookFound: false,
  startupPolicy: 'start-immediately',
  state: 'not_applicable'
} as const

/** A runtime whose pane queries fail exactly like a bare-test OrcaRuntimeService does, and whose
 *  tui-idle wait resolves with whatever wait shape the test hands in. */
function fakeRuntime(waitShape: RuntimeTerminalWait): OrcaRuntimeService {
  const runtime = {
    getRuntimeId: () => 'runtime-gating-fixture',
    // SAFETY: the resolver inside the fact writer's guard must survive this throw.
    getTerminalPtyIdForHandle: () => {
      throw new Error('runtime_unavailable')
    },
    waitForTerminal: vi.fn(
      async (
        _handle: string,
        _options: { condition: string; timeoutMs?: number; acceptsMidTurnInput?: boolean }
      ) => waitShape
    ),
    notifyMessageArrived: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the readiness wait reads only the terminal methods faked above.
  return runtime as unknown as OrcaRuntimeService
}

function startingDispatch(db: OrchestrationDb): { dispatchId: string; runId: string; taskId: string } {
  const runId = db.createRun({
    objective: 'readiness fact gating',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const task = db.createTask({ runId, spec: 'readiness fact gating task' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { agent: 'doubao' }
  })
  return { dispatchId: dispatch.id, runId, taskId: task.id }
}

async function gatingHarness(waitShape: RuntimeTerminalWait) {
  const directory = tempDirectory('orca-doubao-gating-')
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  cleanups.push(() => db.close())
  registerDirectoryRemoval(directory)
  const { dispatchId, runId, taskId } = startingDispatch(db)
  const identity = {
    handle: 'term_worker',
    paneKey: 'tab_gating:leaf',
    processIncarnation: 'pty-gating:<uuid>'
  }
  const bindTerminal = (): void => {
    db.prepareStartingWorkerAuthority({
      dispatchId,
      handle: identity.handle,
      paneKey: identity.paneKey,
      processIncarnation: identity.processIncarnation,
      worktreeId: 'wt-1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
  }
  const handOver = vi.fn(async () => 'handed-over')
  return {
    db,
    dispatchId,
    runtime: fakeRuntime(waitShape),
    args: {
      runtime: null as unknown as OrcaRuntimeService,
      structuredSession: null,
      workerChat: false,
      setupStage: {
        db,
        dispatchId,
        worktreeId: 'wt-1',
        terminalHandle: identity.handle,
        setup: SETUP,
        effects: []
      },
      readiness: { agent: 'doubao' as const, reusesTerminal: true },
      timeoutMs: 5_000,
      readinessDeadline: Date.now() + 5_000,
      onSetupFailed: () => {},
      launchedAt: Date.now(),
      receipt: {
        runId,
        taskId,
        launch: createWorkerLaunchReceipt({ agent: 'doubao' }),
        mode: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: 'gating fixture' }
      },
      handOver,
      bindTerminal,
      onHandedOver: vi.fn(),
      fail: vi.fn(async () => {})
    }
  }
}

describe('worker-start readiness fact gating', () => {  it('records no liveness fact when a reused pane reports its agent already exited; the exit fact and failure remain', async () => {
    const { db, dispatchId, runtime, args } = await gatingHarness({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: false,
      status: 'exited',
      exitCode: 3,
      exitCause: { kind: 'exited', exitCode: 3 }
    })
    args.runtime = runtime
    await expect(handOverWhenReady(args)).rejects.toThrow('Agent did not become ready (exited)')
    expect(args.handOver).not.toHaveBeenCalled()
    expect(args.fail).not.toHaveBeenCalled()
    const facts = db.getAttemptObservationFacts(dispatchId)
    expect(facts.map((fact) => fact.facet)).toEqual(['process_turn'])
    expect(facts[0].payload).toMatchObject({ process: 'stopped' })
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('starting')
  })

  it('records no fact at all for a non-satisfied wait without a blockedReason; the start still fails', async () => {
    const { db, dispatchId, runtime, args } = await gatingHarness({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: false,
      status: 'unknown',
      exitCode: null
    })
    args.runtime = runtime
    await expect(handOverWhenReady(args)).rejects.toThrow('Agent did not become ready (unknown)')
    expect(args.handOver).not.toHaveBeenCalled()
    expect(db.getAttemptObservationFacts(dispatchId)).toEqual([])
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('starting')
  })

  it('records the liveness fact and hands over when the wait is satisfied, surviving a pane query that throws', async () => {
    const { db, dispatchId, runtime, args } = await gatingHarness({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    args.runtime = runtime
    await expect(handOverWhenReady(args)).resolves.toBe('handed-over')
    expect(runtime.waitForTerminal).toHaveBeenCalled()
    const facts = db.getAttemptObservationFacts(dispatchId)
    expect(facts.map((fact) => fact.facet)).toEqual(['liveness'])
    expect(facts[0].payload).toMatchObject({ status: 'live', ptyIds: [] })
    expect(args.handOver).toHaveBeenCalledTimes(1)
  })

  it('cancels observably: the registered wait settles, a later satisfied wait never hands over or records', async () => {
    const { db, dispatchId, runtime, args } = await gatingHarness({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    args.runtime = runtime
    const { waitForTerminal } = runtime as unknown as {
      waitForTerminal: ReturnType<typeof vi.fn> & {
        mockReset: () => void
      }
    }
    // The wait hangs until the test releases it; it honours the abort signal like a real
    // transport does, so cancellation is what ends it.
    let release: ((wait: RuntimeTerminalWait) => void) | undefined
    let released: ((value?: unknown) => void) | undefined
    const releasedPromise = new Promise((resolveReleased) => {
      released = resolveReleased
    })
    let capturedSignal: AbortSignal | undefined
    waitForTerminal.mockImplementation(
      (_handle: string, options: { signal?: AbortSignal }) => {
        capturedSignal = options.signal
        // A real transport refuses a wait whose signal is already aborted instead of hanging.
        if (options.signal?.aborted) {
          released?.()
          return Promise.reject(new Error('aborted'))
        }
        return new Promise<RuntimeTerminalWait>((resolveWait, rejectWait) => {
          release = resolveWait
          options.signal?.addEventListener('abort', () => {
            rejectWait(new Error('aborted'))
            released()
          }, { once: true })
        })
      }
    )
    const startedState = db.getWorkerDispatch(dispatchId)
    expect(startedState).toMatchObject({ state: 'starting' })
    // The real background wait registers through the production waits registry.
    try {
      awaitWorkerAgentInBackground({
      runtime,
      db,
      dispatchId,
      terminalHandle: 'term_worker',
      readiness: { agent: 'doubao', reusesTerminal: true },
      setup: args.setupStage.setup,
      launchedAt: Date.now(),
      handOver: async () => {
        args.handOver()
      },
      bindTerminal: args.bindTerminal,
      fail: args.fail
      })
    } catch (registrationError) {
      throw new Error(`background registration failed: ${String(registrationError)}`)
    }
    // The wait is pending before cancellation lands, as in production.
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    // Attached while the wait is registered: its `then` firing is the production proof that the
    // registered wait received the cancellation and settled.
    let waitSettled = false
    afterWorkerStartWait(dispatchId, 'gating-cancel-proof', () => {
      waitSettled = true
    })
    // The production abandon pair (worker-control's abandon): settle the dispatch, then cancel.
    db.abandonWorkerDispatch(dispatchId, 'runtime-gating-fixture')
    cancelWorkerStartWait(dispatchId)
    // Deterministic sync: the abort reached the wait, the wait rejected, the after-wait ran.
    await releasedPromise
    await vi.waitFor(() => expect(waitSettled).toBe(true))
    // A would-be-ready event released after cancellation must not hand over or record anything.
    release!({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({ state: 'abandoned' })
    expect(args.handOver).not.toHaveBeenCalled()
    expect(args.fail).not.toHaveBeenCalled()
    expect(db.getAttemptObservationFacts(dispatchId)).toEqual([])
  })
})
