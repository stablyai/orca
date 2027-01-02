import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeTerminalWaitBlockedReason } from '#shared/terminal/runtime/runtime-terminal-contracts'
import * as startReport from '../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import '../../../../../../orchestration/db/contract-constants'
import '../../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../../orchestration/db/attempt-outcome-projection'
import {
  awaitWorkerAgentInBackground,
  type AwaitingWorkerStart
} from './worker-start-background-readiness'
import { reportNeverReadyWorkerStart } from '../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { waitForWorkerAgentReady } from '../../../../../../terminal/wait/launched-agent-composer-readiness'
import type * as composerReadiness from '../../../../../../terminal/wait/launched-agent-composer-readiness'
import { terminalExitError } from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import { LaunchedAgentExitedError } from '../../../../../../terminal/wait/launched-agent-exit-watch'
import { isOperatorClosedTerminalError } from '../../../../../../terminal/wait/terminal-wait-results'

vi.mock('../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report', () => ({
  reportBlockedWorkerStart: vi.fn(async () => {}),
  reportNeverReadyWorkerStart: vi.fn(),
  readWorkerStartScreen: vi.fn(async () => '')
}))
vi.mock('../../../../../../terminal/wait/launched-agent-composer-readiness', () => ({
  freshLaunchPtyId: () => null,
  waitForWorkerAgentReady: vi.fn(async () => ({ satisfied: true }))
}))

// The real report, for the case that checks what reaches the agent fallback.
const { reportBlockedWorkerStart } = await vi.importActual<typeof startReport>(
  '../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
)

const { waitForWorkerAgentReady: realWaitForWorkerAgentReady } = await vi.importActual<
  typeof composerReadiness
>('../../../../../../terminal/wait/launched-agent-composer-readiness')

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

/** A pane showing a startup prompt: `shown` says which, null once it reads as gone; `repaint` draws once. */
function promptPane(shown: () => RuntimeTerminalWaitBlockedReason | null) {
  let repaint: (() => void) | undefined
  const runtime = {
    parts: {
      records: { getTerminalPtyIdForHandle: () => 'pty-1' },
      mail: { notifyMessageArrived: () => {} },
      output: {
        subscribeToTerminalData: (_pty: string, listener: () => void) => {
          repaint = listener
          return () => {}
        }
      },
      input: {
        waitForTerminal: (_handle: string, options: { condition: string }) =>
          options.condition === 'exit'
            ? new Promise(() => {})
            : Promise.resolve(
                shown() ? { satisfied: false, blockedReason: shown() } : { satisfied: true }
              )
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
  return { runtime: runtime as unknown as OrcaRuntimeService, repaint: () => repaint?.() }
}

/** A real Dispatch whose created terminal is in its custody, as placement leaves it. */
function startingDispatch(liveIncarnation?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-never-ready-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runId = db.runs.createRun({
    objective: 'start',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const task = db.tasks.createTask({ runId, spec: 'slow agent' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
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
  db.workerAuthority.recordCreatedWorkerTerminalCustody({
    dispatchId: dispatch.id,
    ...identity,
    worktreeId: 'wt-1'
  })
  const bindTerminal = () =>
    db.workerAuthority.prepareStartingWorkerAuthority({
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
  /** Runs a start whose prompt never clears past its 10-minute deadline. */
  async function neverReady(liveIncarnation?: string) {
    vi.useFakeTimers()
    const started = startingDispatch(liveIncarnation)
    const { db, dispatchId, identity, bindTerminal } = started
    awaitWorkerAgentInBackground({
      runtime: promptPane(() => 'codex-trust-workspace').runtime,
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

  it('keeps the start when a resumed worker reads its brief during the final screen read', async () => {
    vi.useFakeTimers()
    const { db, dispatchId, identity, bindTerminal } = startingDispatch()
    let fetched = false
    vi.mocked(startReport.readWorkerStartScreen).mockImplementationOnce(async () => {
      fetched = true
      return ''
    })
    awaitWorkerAgentInBackground({
      runtime: promptPane(() => 'codex-trust-workspace').runtime,
      db,
      dispatchId,
      terminalHandle: identity.handle,
      readiness: {
        agent: 'codebuddy',
        reusesTerminal: false,
        carriedPrompt: { hasFetchedBrief: () => fetched, onBriefFetched: () => () => {} }
      },
      setup: SETUP,
      launchedAt: Date.now(),
      blockedReason: 'codex-trust-workspace',
      handOver: async () => {
        bindTerminal()
        db.workerDispatches.markWorkerDispatchReady(dispatchId)
      },
      bindTerminal,
      fail: async () => {}
    })
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(db.workerDispatches.getWorkerDispatch(dispatchId)?.state).toBe('ready')
  })

  it('never binds a process that replaced the one the start created', async () => {
    const replaced = 'pty-live:33333333-3333-4333-8333-333333333333'
    const { db, dispatchId, identity } = await neverReady(replaced)
    expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'failed',
      agent_terminal_handle: null
    })
    expect(
      db.workerStops.isDispatchProcessCurrent({
        dispatchId,
        ...identity,
        processIncarnation: replaced
      })
    ).toBe(false)
  })

  it('reports a sign-in screen that follows another prompt, so the worker can try its backups', async () => {
    vi.useFakeTimers()
    vi.mocked(startReport.reportBlockedWorkerStart).mockClear()
    const { db, dispatchId, identity, bindTerminal } = startingDispatch()
    let screen: RuntimeTerminalWaitBlockedReason = 'agent-trust-workspace'
    const pane = promptPane(() => screen)
    awaitWorkerAgentInBackground({
      runtime: pane.runtime,
      db,
      dispatchId,
      terminalHandle: identity.handle,
      readiness: { agent: 'claude', reusesTerminal: false },
      setup: SETUP,
      launchedAt: Date.now(),
      blockedReason: 'agent-trust-workspace',
      handOver: vi.fn(async () => {}),
      bindTerminal,
      fail: vi.fn(async () => {})
    })
    await vi.advanceTimersByTimeAsync(5_000)
    screen = 'agent-sign-in-prompt'
    pane.repaint()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(
      vi.mocked(startReport.reportBlockedWorkerStart).mock.calls.map((call) => call[4])
    ).toEqual(['agent-trust-workspace', 'agent-sign-in-prompt'])
  })

  it('reports a sign-in screen that comes a quiet moment after another prompt was answered', async () => {
    vi.useFakeTimers()
    vi.mocked(startReport.reportBlockedWorkerStart).mockClear()
    const { db, dispatchId, identity, bindTerminal } = startingDispatch()
    let answered = false
    const pane = promptPane(() => (answered ? null : 'agent-trust-workspace'))
    vi.mocked(waitForWorkerAgentReady).mockResolvedValueOnce({
      handle: identity.handle,
      condition: 'tui-idle',
      satisfied: false,
      status: 'running',
      exitCode: null,
      blockedReason: 'agent-sign-in-prompt'
    })
    awaitWorkerAgentInBackground({
      runtime: pane.runtime,
      db,
      dispatchId,
      terminalHandle: identity.handle,
      readiness: { agent: 'claude', reusesTerminal: false },
      setup: SETUP,
      launchedAt: Date.now(),
      blockedReason: 'agent-trust-workspace',
      handOver: vi.fn(async () => {}),
      bindTerminal,
      fail: vi.fn(async () => {})
    })
    await vi.advanceTimersByTimeAsync(5_000)
    answered = true
    pane.repaint()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(
      vi.mocked(startReport.reportBlockedWorkerStart).mock.calls.map((call) => call[4])
    ).toEqual(['agent-trust-workspace', 'agent-sign-in-prompt'])
  })

  it('hands a sign-in screen after an earlier reported prompt to the agent fallback', async () => {
    const { db, dispatchId, identity } = startingDispatch()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the report reads only the methods faked here.
    const runtime = {
      notifyMessageArrived: () => {},
      parts: { queries: { readTerminal: async () => ({ tail: [] }) } }
    } as unknown as Parameters<typeof reportBlockedWorkerStart>[0]
    const signIns: (true | undefined)[] = []
    const agentFallback = vi.fn(
      (...[, , stop]: Parameters<NonNullable<Parameters<typeof reportBlockedWorkerStart>[6]>>) => {
        signIns.push(stop.blockedStart?.signIn)
        return false
      }
    )
    for (const reason of ['agent-trust-workspace', 'agent-sign-in-prompt'] as const) {
      await reportBlockedWorkerStart(
        runtime,
        db,
        dispatchId,
        identity.handle,
        reason,
        undefined,
        agentFallback
      )
    }
    expect(signIns).toEqual([undefined, true])
  })
})

describe('a worker start whose agent is not ready', () => {
  /** Waits on the mocked readiness wait; a slow agent's wait only ends at the deadline. */
  function start(waitFor: () => Promise<unknown>, blockedReason?: 'codex-trust-workspace') {
    vi.useFakeTimers()
    vi.mocked(reportNeverReadyWorkerStart).mockClear()
    vi.mocked(waitForWorkerAgentReady).mockImplementation((_runtime, _handle, args) => {
      // The real wait ends with a timeout when its deadline aborts it.
      const timedOut = new Promise<never>((_resolve, reject) =>
        args.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only the wait fields each test sets.
      return Promise.race([waitFor(), timedOut]) as never
    })
    const started = startingDispatch()
    const fail = vi.fn(async (_error: unknown, _stage: string) => {})
    awaitWorkerAgentInBackground({
      runtime: promptPane(() => null).runtime,
      db: started.db,
      dispatchId: started.dispatchId,
      terminalHandle: started.identity.handle,
      readiness: { agent: 'codex', reusesTerminal: false },
      setup: SETUP,
      launchedAt: Date.now(),
      ...(blockedReason ? { blockedReason } : {}),
      handOver: vi.fn(async () => {}),
      bindTerminal: started.bindTerminal,
      fail
    })
    const handedToFallback = () =>
      vi.mocked(reportNeverReadyWorkerStart).mock.calls.map((call) => call[4] !== undefined)
    return { ...started, fail, handedToFallback }
  }

  /** The real wait on a pane whose process died, whose failure names what it printed. */
  const exitedWithOutput = () =>
    realWaitForWorkerAgentReady(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only these runtime members.
      {
        parts: {
          output: {
            readExitedLaunchOutput: () => 'command not found',
            readRecentTerminalOutput: () => '',
            subscribeToTerminalData: () => () => {}
          },
          ptyHost: { getPtyLivenessVerdict: () => ({ status: 'exited', incarnationId: 'i1' }) },
          startupPrompts: {
            waitForFreshWorkerComposer: () =>
              Promise.reject(terminalExitError('terminal_exited', null))
          },
          input: {
            waitForTerminal: () => Promise.reject(terminalExitError('terminal_exited', null))
          }
        }
      } as never,
      'term_worker',
      {
        agent: 'codex',
        reusesTerminal: false,
        timeoutMs: 60_000,
        creation: { handle: 'term_worker', ptyId: 'pty-1', incarnationId: 'i1' }
      }
    )

  /** Never resolves on its own: the agent is alive but slow. */
  const slow = () => new Promise(() => {})

  it.each([
    [
      'its launch command returns to the shell',
      () => Promise.reject(new LaunchedAgentExitedError('exited'))
    ],
    ['its terminal exits with output on its screen', exitedWithOutput],
    ['its terminal exits', () => Promise.resolve({ satisfied: false, status: 'exited' })]
  ])('moves to a fallback agent when %s before it is ready', async (_name, waitFor) => {
    const worker = start(waitFor)
    await vi.advanceTimersByTimeAsync(1000)
    expect(worker.handedToFallback()).toEqual([true])
    expect(worker.fail).not.toHaveBeenCalled()
    expect(worker.db.workerDispatches.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
  })

  it('keeps the launch diagnostic when a never-ready worker returns to the shell', async () => {
    const worker = start(() =>
      Promise.reject(new LaunchedAgentExitedError('demo: command not found'))
    )
    await vi.advanceTimersByTimeAsync(1000)
    expect(worker.db.workerDispatches.getWorkerDispatch(worker.dispatchId)?.last_error).toContain(
      'demo: command not found'
    )
  })

  it('leaves a start whose pane a person closed to the close path, with no fallback move', async () => {
    const worker = start(() =>
      Promise.resolve({
        satisfied: false,
        status: 'exited',
        exitCause: { kind: 'operator_close' }
      })
    )
    await vi.advanceTimersByTimeAsync(1000)
    expect(worker.handedToFallback()).toEqual([])
    expect(worker.fail).toHaveBeenCalledTimes(1)
    expect(isOperatorClosedTerminalError(worker.fail.mock.calls[0]?.[0])).toBe(true)
  })

  it('never fails a slow agent that is still running before its deadline', async () => {
    const worker = start(slow)
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(worker.handedToFallback()).toEqual([])
    expect(worker.fail).not.toHaveBeenCalled()
    expect(worker.db.workerDispatches.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')
    // At its deadline it fails as one that never got ready.
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(worker.handedToFallback()).toEqual([true])
  })

  it('moves an agent still not ready after a person answered its startup prompt', async () => {
    const worker = start(slow, 'codex-trust-workspace')
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(worker.handedToFallback()).toEqual([true])
  })
})
