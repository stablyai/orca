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
import {
  awaitWorkerAgentInBackground,
  type AwaitingWorkerStart
} from './worker-start-background-readiness'
import { waitForWorkerAgentReady } from '../../../../../../terminal/wait/launched-agent-composer-readiness'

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

/** A pane showing a startup prompt: `cleared` says when it reads as gone; `repaint` draws once. */
function promptPane(cleared: () => boolean) {
  let repaint: (() => void) | undefined
  const runtime = {
    getTerminalPtyIdForHandle: () => 'pty-1',
    subscribeToTerminalData: (_pty: string, listener: () => void) => {
      repaint = listener
      return () => {}
    },
    waitForTerminal: (_handle: string, options: { condition: string }) =>
      options.condition === 'exit'
        ? new Promise(() => {})
        : Promise.resolve(
            cleared()
              ? { satisfied: true }
              : { satisfied: false, blockedReason: 'codex-trust-workspace' }
          ),
    notifyMessageArrived: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
  return { runtime: runtime as unknown as OrcaRuntimeService, repaint: () => repaint?.() }
}

/** A worker whose startup prompt the person answers at `answeredAt`: the pane repaints once, then
 *  stays quiet, and the stale prompt reads as gone only after 3 s of that quiet. */
function answeredPromptWorker(answeredAt: number) {
  const pane = promptPane(() => Date.now() >= answeredAt + 3000)
  let stage = 'starting'
  const db = {
    recordWorkerStage: ({ stage: next }: { stage: string }) => {
      stage = next
    },
    getWorkerDispatch: () => ({ state: 'starting', stage }),
    failWorkerStart: vi.fn()
  }
  const handOver = vi.fn(async () => {})
  awaitWorkerAgentInBackground({
    runtime: pane.runtime,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the dispatch methods faked above.
    db: db as unknown as OrchestrationDb,
    dispatchId: 'ctx_1',
    terminalHandle: 'term_1',
    readiness: { agent: 'codex', reusesTerminal: false },
    setup: SETUP,
    launchedAt: Date.now(),
    blockedReason: 'codex-trust-workspace',
    handOver,
    bindTerminal: () => {},
    fail: vi.fn(async () => {})
  })
  return { handOver, db, repaint: pane.repaint }
}

/** A real Dispatch whose created terminal is in its custody, as placement leaves it. */
function startingDispatch(liveIncarnation?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-never-ready-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runId = db.createRun({
    objective: 'start',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const task = db.createTask({ runId, spec: 'slow agent' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  const identity = {
    handle: 'term_1',
    paneKey: 'tab_1:leaf',
    processIncarnation: 'pty-live:22222222-2222-4222-8222-222222222222'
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
      processIncarnation: liveIncarnation ?? identity.processIncarnation,
      worktreeId: 'wt-1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
  return { db, dispatchId: dispatch.id, identity, bindTerminal }
}

describe('a worker start waiting on a startup prompt', () => {
  it('types the brief once the answered prompt clears, with no further output', async () => {
    vi.useFakeTimers()
    const worker = answeredPromptWorker(Date.now() + 1000)
    await vi.advanceTimersByTimeAsync(1000)
    worker.repaint()
    await vi.advanceTimersByTimeAsync(5000)
    expect(worker.handOver).toHaveBeenCalledTimes(1)
    expect(worker.db.failWorkerStart).not.toHaveBeenCalled()
  })

  /** Runs a start whose prompt never clears past its 10-minute deadline. */
  async function neverReady(liveIncarnation?: string) {
    vi.useFakeTimers()
    const started = startingDispatch(liveIncarnation)
    const { db, dispatchId, identity, bindTerminal } = started
    awaitWorkerAgentInBackground({
      runtime: promptPane(() => false).runtime,
      db,
      dispatchId,
      terminalHandle: identity.handle,
      readiness: { agent: 'codex', reusesTerminal: false },
      setup: SETUP,
      launchedAt: Date.now(),
      blockedReason: 'codex-trust-workspace',
      handOver: vi.fn(async () => {}),
      bindTerminal,
      fail: vi.fn(async () => {})
    })
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    return started
  }

  it('leaves a start that never got ready releasable: its open terminal is bound as its own', async () => {
    const { db, dispatchId, identity } = await neverReady()
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      agent_terminal_handle: identity.handle
    })
    expect(db.isDispatchProcessCurrent({ dispatchId, ...identity })).toBe(true)
  })

  it('never binds a process that replaced the one the start created', async () => {
    const replaced = 'pty-live:33333333-3333-4333-8333-333333333333'
    const { db, dispatchId, identity } = await neverReady(replaced)
    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      agent_terminal_handle: null
    })
    expect(
      db.isDispatchProcessCurrent({ dispatchId, ...identity, processIncarnation: replaced })
    ).toBe(false)
  })
})

describe('a follow-up waiting on a retained terminal whose agent is mid-turn', () => {
  const TURN_ENDS_AT_MS = 15 * 60_000

  afterEach(() => {
    vi.mocked(waitForWorkerAgentReady).mockReset()
  })

  /** The pane's agent works its own turn for `turnMs`, then takes input. */
  function busyPane(pane: { incarnation: string; working: boolean }, turnMs: number) {
    const turnEndsAt = Date.now() + turnMs
    vi.mocked(waitForWorkerAgentReady).mockImplementation(
      (_runtime, handle, { signal }) =>
        new Promise((resolve, reject) => {
          const ready = setTimeout(
            () =>
              resolve({
                handle,
                condition: 'tui-idle',
                satisfied: true,
                status: 'running',
                exitCode: null
              }),
            turnEndsAt - Date.now()
          )
          // A real waiter settles a moment after its abort.
          signal?.addEventListener('abort', () => {
            clearTimeout(ready)
            setTimeout(() => reject(new Error('request_aborted')), 5)
          })
        })
    )
    const runtime = {
      getTerminalPtyIdForHandle: () => 'pty-1',
      getTerminalProcessIncarnation: () => pane.incarnation,
      getTerminalAgentStatus: async (handle: string) => ({
        handle,
        isRunningAgent: true,
        status: pane.working ? 'working' : 'idle'
      }),
      notifyMessageArrived: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
    return runtime as unknown as OrcaRuntimeService
  }

  function followUp(
    reusesTerminal: boolean,
    pane = { incarnation: 'pty-1:a', working: true },
    turnMs = TURN_ENDS_AT_MS
  ) {
    vi.useFakeTimers()
    let state = 'starting'
    let stage = 'starting'
    const db = {
      recordWorkerStage: ({ stage: next }: { stage: string }) => {
        stage = next
      },
      getWorkerDispatch: () => ({ state, stage }),
      failWorkerStart: vi.fn(() => {
        state = 'failed'
      })
    }
    const handOver = vi.fn(async () => {})
    awaitWorkerAgentInBackground({
      runtime: busyPane(pane, turnMs),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the dispatch methods faked above.
      db: db as unknown as OrchestrationDb,
      dispatchId: 'ctx_1',
      terminalHandle: 'term_1',
      readiness: { agent: 'omp', reusesTerminal },
      setup: SETUP,
      launchedAt: Date.now(),
      handOver,
      bindTerminal: () => {},
      fail: vi.fn(async () => {})
    })
    return { db, handOver, pane, stop: () => (state = 'stopping') }
  }

  it('types the brief once when the turn ends, past the startup deadline', async () => {
    const { db, handOver } = followUp(true)
    await vi.advanceTimersByTimeAsync(TURN_ENDS_AT_MS + 1000)
    expect(db.failWorkerStart).not.toHaveBeenCalled()
    expect(handOver).toHaveBeenCalledTimes(1)
  })

  it('fails at the deadline once the pane runs another process', async () => {
    const { db, handOver, pane } = followUp(true)
    await vi.advanceTimersByTimeAsync(60_000)
    pane.incarnation = 'pty-1:b'
    await vi.advanceTimersByTimeAsync(TURN_ENDS_AT_MS)
    expect(db.failWorkerStart).toHaveBeenCalledTimes(1)
    expect(handOver).not.toHaveBeenCalled()
  })

  it('fails at the deadline when its agent is not working', async () => {
    const { db, handOver } = followUp(true, { incarnation: 'pty-1:a', working: false })
    await vi.advanceTimersByTimeAsync(TURN_ENDS_AT_MS)
    expect(db.failWorkerStart).toHaveBeenCalledTimes(1)
    expect(handOver).not.toHaveBeenCalled()
  })

  it('still fails a fresh launch at its startup deadline', async () => {
    const { db, handOver } = followUp(false)
    await vi.advanceTimersByTimeAsync(TURN_ENDS_AT_MS)
    expect(db.failWorkerStart).toHaveBeenCalledTimes(1)
    expect(handOver).not.toHaveBeenCalled()
  })

  it('fails once its agent has worked past the longest wait for a turn', async () => {
    const { db, handOver } = followUp(true, undefined, 3 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000 - 1000)
    expect(db.failWorkerStart).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(db.failWorkerStart).toHaveBeenCalledWith(
      'ctx_1',
      'agent_readiness',
      "Its agent wasn't ready within 2 h, so Orca never typed its brief."
    )
    expect(handOver).not.toHaveBeenCalled()
  })

  it('delivers nothing once the dispatch is stopped during an extended wait', async () => {
    const { db, handOver, stop } = followUp(true)
    await vi.advanceTimersByTimeAsync(12 * 60_000)
    stop()
    await vi.advanceTimersByTimeAsync(TURN_ENDS_AT_MS)
    expect(db.failWorkerStart).not.toHaveBeenCalled()
    expect(handOver).not.toHaveBeenCalled()
  })
})
