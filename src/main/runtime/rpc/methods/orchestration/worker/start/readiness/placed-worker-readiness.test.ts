import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SETUP_COMPLETE_MESSAGE,
  SETUP_FAILED_MESSAGE_PREFIX
} from '../../../../../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { WorkerEffect, WorkerSetupReceipt } from '../placement/worker-placement-topology'
import { handOverWhenReady } from './placed-worker-readiness'

const agent = vi.hoisted(() => ({
  ready: false,
  paneExited: false,
  waiting: new Set<() => void>()
}))

vi.mock('../../../../../../terminal/wait/launched-agent-composer-readiness', () => ({
  freshLaunchPtyId: () => null,
  waitForWorkerAgentReady: (
    _runtime: unknown,
    handle: string,
    wait: { timeoutMs: number; signal?: AbortSignal }
  ) =>
    new Promise((resolve, reject) => {
      if (agent.paneExited) {
        reject(new Error('terminal_exited'))
        return
      }
      const settle = (outcome: () => void) => {
        clearTimeout(timer)
        agent.waiting.delete(onReady)
        outcome()
      }
      const onReady = () =>
        settle(() => resolve({ handle, condition: 'tui-idle', satisfied: true, status: 'running' }))
      const timer = setTimeout(() => settle(() => reject(new Error('timeout'))), wait.timeoutMs)
      wait.signal?.addEventListener('abort', () => settle(() => reject(wait.signal?.reason)), {
        once: true
      })
      if (agent.ready) {
        onReady()
      } else {
        agent.waiting.add(onReady)
      }
    })
}))

function agentBecomesReady(): void {
  agent.ready = true
  for (const onReady of agent.waiting) {
    onReady()
  }
}

afterEach(() => {
  vi.useRealTimers()
  agent.ready = false
  agent.paneExited = false
  agent.waiting.clear()
})

const BUDGET_MS = 60_000
const SETUP_BUDGET_MS = 180_000
const SETUP_LIMIT_MS = 2 * 60 * 60_000

/** A structured worker start behind a running wait-for-setup Setup whose exit the test decides. */
function structuredStart() {
  let exitSetup: (exitCode: number) => void = () => {}
  let loseSetup: (error: Error) => void = () => {}
  let setupWaits = 0
  const runtime = {
    waitForSetupTerminalCompletion: (_handle: string, signal?: AbortSignal) =>
      new Promise<{ exitCode: number | null }>((resolve, reject) => {
        setupWaits += 1
        exitSetup = (exitCode) => resolve({ exitCode })
        loseSetup = reject
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    readTerminal: () => Promise.reject(new Error('no screen'))
  }
  let stage = 'terminal_readying'
  const db = {
    recordWorkerStage: ({ stage: next }: { stage: string }) => {
      stage = next
    },
    getWorkerDispatch: () => ({ state: 'starting', stage })
  }
  const setup: WorkerSetupReceipt = {
    requested: 'run',
    effective: 'run',
    source: 'repo',
    hookFound: true,
    startupPolicy: 'wait-for-setup',
    state: 'running'
  }
  const effects: WorkerEffect[] = [
    { kind: 'setup', action: 'run', state: 'running', terminalId: 'term_setup' }
  ]
  const handOver = vi.fn(async (_deliveryDeadline?: number) => 'brief delivered')
  const fail = vi.fn(async (error: unknown) => ({
    failed: error instanceof Error ? error.message : String(error)
  }))
  const onHandedOver = vi.fn()
  const onSetupFailed = vi.fn()
  const start = handOverWhenReady({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the structured setup wait reads only the methods faked above.
    runtime: runtime as unknown as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a structured start reads no session field before hand-over.
    structuredSession: {} as never,
    workerChat: false,
    setupStage: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait records and reads only the stage faked above.
      db: db as unknown as OrchestrationDb,
      dispatchId: 'dispatch-1',
      worktreeId: 'worktree-1',
      terminalHandle: 'term_worker',
      setup,
      effects
    },
    readiness: { agent: 'claude', reusesTerminal: false },
    timeoutMs: BUDGET_MS,
    setupTimeoutMs: SETUP_BUDGET_MS,
    launchedAt: Date.now(),
    receipt: {
      runId: 'run-1',
      taskId: 'task-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes these back.
      launch: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes these back.
      mode: {} as never
    },
    onSetupFailed,
    handOver,
    bindTerminal: () => {},
    onHandedOver,
    fail
  })
  return {
    start,
    exitSetup: (code: number) => exitSetup(code),
    loseSetup: (error: Error) => loseSetup(error),
    setupWaits: () => setupWaits,
    setup,
    handOver,
    fail,
    onHandedOver,
    onSetupFailed
  }
}

describe('a structured worker start behind wait-for-setup', () => {
  it("hands over with the agent's full budget when Setup outlasts it but not its own", async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(120_000)
    worker.exitSetup(0)
    const setupEndedAt = Date.now()
    expect(await worker.start).toBe('brief delivered')
    expect(worker.handOver.mock.calls[0]?.[0]).toBe(setupEndedAt + BUDGET_MS)
    expect(worker.setup.state).toBe('succeeded')
  })

  it('fails the start when Setup fails within the budget', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    worker.exitSetup(1)
    await expect(worker.start).rejects.toThrow(
      'Setup did not finish before the structured worker started (exited).'
    )
    expect(worker.onSetupFailed).toHaveBeenCalled()
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it("keeps starting past Setup's budget and hands over once Setup succeeds", async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(SETUP_BUDGET_MS)
    expect(await worker.start).toMatchObject({
      state: 'starting',
      stage: 'awaiting_agent',
      nextCommands: expect.arrayContaining(['orca terminal read --terminal term_setup --screen'])
    })
    expect(await worker.start).not.toHaveProperty('readyBy')
    expect(worker.handOver).not.toHaveBeenCalled()

    // Past the old 10 min limit counted from launch: Setup now gets 2 h.
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    worker.exitSetup(0)
    const setupEndedAt = Date.now()
    await vi.waitFor(() => expect(worker.onHandedOver).toHaveBeenCalledWith('brief delivered'))
    // A fresh delivery budget from Setup's end (waitFor's own polling moves the fake clock a little).
    const deliveryDeadline = worker.handOver.mock.calls[0]?.[0] ?? 0
    expect(deliveryDeadline - setupEndedAt).toBeGreaterThanOrEqual(BUDGET_MS)
    expect(deliveryDeadline - setupEndedAt).toBeLessThan(BUDGET_MS + 1_000)
    expect(worker.setup.state).toBe('succeeded')
    expect(worker.fail).not.toHaveBeenCalled()
    // One Setup wait spans the budget and the background: the setup terminal is never looked up again.
    expect(worker.setupWaits()).toBe(1)
  })

  it("fails the start when Setup fails after Setup's budget", async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(SETUP_BUDGET_MS)
    expect(await worker.start).toMatchObject({ state: 'starting' })

    worker.exitSetup(1)
    await vi.waitFor(() =>
      expect(worker.onHandedOver).toHaveBeenCalledWith({
        failed: 'Setup did not finish before the structured worker started (exited).'
      })
    )
    expect(worker.setup.state).toBe('failed')
    expect(worker.onSetupFailed).toHaveBeenCalled()
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('fails the start when Setup is still running 2 h after launch', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(SETUP_BUDGET_MS)
    expect(await worker.start).toMatchObject({ state: 'starting' })

    await vi.advanceTimersByTimeAsync(SETUP_LIMIT_MS - SETUP_BUDGET_MS - 1)
    expect(worker.onHandedOver).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() =>
      expect(worker.onHandedOver).toHaveBeenCalledWith({
        failed: 'Setup did not finish before the structured worker started (timeout).'
      })
    )
    expect(worker.setup.state).toBe('running')
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('fails the start, sending nothing, when Orca loses sight of Setup within the budget', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    worker.loseSetup(new Error('terminal_handle_stale'))
    await expect(worker.start).rejects.toThrow(
      'Orca lost sight of Setup (terminal_handle_stale), so it never sent the brief; Setup may still be running.'
    )
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it("fails the start, sending nothing, when Orca loses sight of Setup after Setup's budget", async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(SETUP_BUDGET_MS)
    expect(await worker.start).toMatchObject({ state: 'starting' })

    worker.loseSetup(new Error('terminal_handle_stale'))
    await vi.waitFor(() =>
      expect(worker.onHandedOver).toHaveBeenCalledWith({
        failed:
          'Orca lost sight of Setup (terminal_handle_stale), so it never sent the brief; Setup may still be running.'
      })
    )
    expect(worker.handOver).not.toHaveBeenCalled()
  })
})

function terminalStartBehindSetup(budgets: { timeoutMs: number; setupTimeoutMs: number }) {
  let paneOutput: (chunk: string) => void = () => {}
  const exitWaits = new Set<() => void>()
  const runtime = {
    waitForTerminal: (handle: string, wait: { condition: 'exit'; signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const onExit = () => {
          exitWaits.delete(onExit)
          resolve({ handle, condition: wait.condition, satisfied: true, status: 'exited' })
        }
        exitWaits.add(onExit)
        wait.signal?.addEventListener(
          'abort',
          () => {
            exitWaits.delete(onExit)
            reject(new Error('request_aborted'))
          },
          { once: true }
        )
      }),
    getTerminalPtyIdForHandle: () => 'pty-worker',
    subscribeToTerminalData: (_ptyId: string, listener: (chunk: string) => void) => {
      paneOutput = listener
      return () => {}
    },
    readRecentTerminalOutput: () => '',
    readTerminal: () => Promise.reject(new Error('no screen'))
  }
  let stage = 'terminal_readying'
  const db = {
    recordWorkerStage: ({ stage: next }: { stage: string }) => {
      stage = next
    },
    getWorkerDispatch: () => ({ state: 'starting', stage })
  }
  const setup: WorkerSetupReceipt = {
    requested: 'run',
    effective: 'run',
    source: 'repo',
    hookFound: true,
    startupPolicy: 'wait-for-setup',
    state: 'running'
  }
  const handOver = vi.fn(async (_deliveryDeadline?: number) => 'brief delivered')
  const onSetupFailed = vi.fn()
  const start = handOverWhenReady({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal wait reads only the methods faked above.
    runtime: runtime as unknown as OrcaRuntimeService,
    structuredSession: null,
    workerChat: false,
    setupStage: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait records and reads only the stage faked above.
      db: db as unknown as OrchestrationDb,
      dispatchId: 'dispatch-2',
      worktreeId: 'worktree-1',
      terminalHandle: 'term_worker',
      setup,
      effects: [{ kind: 'setup', action: 'run', state: 'running', terminalId: 'term_setup' }]
    },
    readiness: { agent: 'claude', reusesTerminal: false },
    ...budgets,
    launchedAt: Date.now(),
    receipt: {
      runId: 'run-1',
      taskId: 'task-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes these back.
      launch: {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes these back.
      mode: {} as never
    },
    onSetupFailed,
    handOver,
    bindTerminal: () => {},
    onHandedOver: vi.fn(),
    fail: vi.fn(async () => undefined)
  })
  const paneExits = () => {
    agent.paneExited = true
    for (const onExit of exitWaits) {
      onExit()
    }
  }
  return {
    start,
    print: (line: string) => paneOutput(line),
    paneExits,
    exitWaits: () => exitWaits.size,
    setup,
    onSetupFailed
  }
}

describe('a terminal worker start behind wait-for-setup', () => {
  it("gives the agent its full budget after a Setup that outlasts it but not Setup's own", async () => {
    vi.useFakeTimers()
    const worker = terminalStartBehindSetup({
      timeoutMs: BUDGET_MS,
      setupTimeoutMs: SETUP_BUDGET_MS
    })
    await vi.advanceTimersByTimeAsync(120_000)
    worker.print(SETUP_COMPLETE_MESSAGE)
    await vi.advanceTimersByTimeAsync(BUDGET_MS - 1_000)
    agentBecomesReady()
    expect(await worker.start).toBe('brief delivered')
    expect(worker.setup.state).toBe('succeeded')
    expect(worker.exitWaits()).toBe(0)
  })

  it("answers at Setup's own budget while Setup still runs, before the agent's would end", async () => {
    vi.useFakeTimers()
    const worker = terminalStartBehindSetup({ timeoutMs: BUDGET_MS, setupTimeoutMs: 30_000 })
    let receipt: unknown
    void worker.start.then((value) => {
      receipt = value
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(receipt).toMatchObject({
      state: 'starting',
      stage: 'awaiting_agent',
      setup: { state: 'running' }
    })
  })

  it('fails the start as a Setup failure as soon as Setup fails', async () => {
    vi.useFakeTimers()
    const worker = terminalStartBehindSetup({
      timeoutMs: BUDGET_MS,
      setupTimeoutMs: SETUP_BUDGET_MS
    })
    const failed = expect(worker.start).rejects.toThrow('Setup failed, so its agent never started.')
    await vi.advanceTimersByTimeAsync(10_000)
    worker.print(`${SETUP_FAILED_MESSAGE_PREFIX}1); skipping agent startup.`)
    await failed
    expect(worker.onSetupFailed).toHaveBeenCalled()
  })

  it('fails the start as soon as its terminal exits while Setup runs', async () => {
    vi.useFakeTimers()
    const worker = terminalStartBehindSetup({
      timeoutMs: BUDGET_MS,
      setupTimeoutMs: SETUP_BUDGET_MS
    })
    let failure: unknown
    worker.start.catch((error: unknown) => {
      failure = error
    })
    await vi.advanceTimersByTimeAsync(5_000)
    worker.paneExits()
    await vi.advanceTimersByTimeAsync(0)
    expect(failure).toMatchObject({ message: 'terminal_exited' })
    expect(worker.onSetupFailed).not.toHaveBeenCalled()
    expect(worker.setup.state).toBe('running')
  })
})
