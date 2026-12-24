import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  SETUP_COMPLETE_MESSAGE,
  SETUP_FAILED_MESSAGE_PREFIX,
  SETUP_WAIT_MESSAGE
} from '../../../../../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { WorkerEffect, WorkerSetupReceipt } from '../placement/worker-placement-topology'
import { handOverWhenReady } from './placed-worker-readiness'

// The wrapper's wait line and `sleep` loop read as an agent at rest, so readiness alone says ready.
vi.mock('../../../../../../terminal/wait/launched-agent-composer-readiness', async (original) => ({
  ...(await original<object>()),
  waitForWorkerAgentReady: vi.fn(async () => ({ satisfied: true, status: 'idle' }))
}))

afterEach(() => {
  vi.useRealTimers()
})

const BUDGET_MS = 60_000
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
    inStartupTerminal: false,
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
    readinessDeadline: Date.now() + BUDGET_MS,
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

/** A terminal worker whose launch waits behind a running wait-for-setup Setup; `print` is its pane.
 *  `reload`: the window reloads at once, ending every exit wait bound to the renderer.
 *  `inStartupTerminal`: false when the agent was opened later, so no wrapper runs in its pane. */
function terminalStart({ reload = false, inStartupTerminal = true } = {}) {
  const listeners = new Set<(data: string) => void>()
  let output = `\x1b]133;C\x07${SETUP_WAIT_MESSAGE}\r\n`
  const print = (data: string): void => {
    output += data
    for (const listener of listeners) {
      listener(data)
    }
  }
  const runtime = {
    getTerminalPtyIdForHandle: () => 'pty-1',
    subscribeToTerminalData: (_ptyId: string, listener: (data: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    readRecentTerminalOutput: () => output,
    readLaunchedAgentForeground: async () => 'shell',
    waitForTerminal: (
      _handle: string,
      options: { signal?: AbortSignal; outlivesRenderer?: boolean }
    ) =>
      new Promise((_resolve, reject) => {
        if (reload && !options.outlivesRenderer) {
          reject(new Error('terminal_handle_stale'))
        }
        options.signal?.addEventListener('abort', () => reject(new Error('request_aborted')))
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
  const handOver = vi.fn(async (_deliveryDeadline?: number) => 'brief delivered')
  const onHandedOver = vi.fn()
  const onSetupFailed = vi.fn()
  const fail = vi.fn(async (error: unknown) => ({ failed: String(error) }))
  const start = handOverWhenReady({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
    runtime: runtime as unknown as OrcaRuntimeService,
    structuredSession: null,
    workerChat: false,
    inStartupTerminal,
    setupStage: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait records and reads only the stage faked above.
      db: db as unknown as OrchestrationDb,
      dispatchId: 'dispatch-1',
      worktreeId: 'worktree-1',
      terminalHandle: 'term_worker',
      setup,
      effects: [{ kind: 'setup', action: 'run', state: 'running', terminalId: 'term_setup' }]
    },
    readiness: {
      agent: 'omp',
      reusesTerminal: false,
      creation: { handle: 'term_worker', ptyId: 'pty-1' }
    },
    timeoutMs: BUDGET_MS,
    readinessDeadline: Date.now() + BUDGET_MS,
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
    print,
    setup,
    handOver,
    fail,
    onHandedOver,
    onSetupFailed
  }
}

describe('a terminal worker start behind wait-for-setup', () => {
  it('types nothing until Setup ends and its agent draws', async () => {
    vi.useFakeTimers()
    const worker = terminalStart()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.setup.state).toBe('running')

    // The wrapper's own line is not the agent.
    worker.print(`${SETUP_COMPLETE_MESSAGE}\r\n`)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(worker.handOver).not.toHaveBeenCalled()

    worker.print('\x1b[?2004h\x1b[2J> ')
    expect(await worker.start).toBe('brief delivered')
    expect(worker.setup.state).toBe('succeeded')
  })

  it('past the budget, still types nothing until Setup ends and its agent draws', async () => {
    vi.useFakeTimers()
    const worker = terminalStart()
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
    expect(await worker.start).toMatchObject({ state: 'starting', stage: 'awaiting_agent' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(worker.handOver).not.toHaveBeenCalled()

    worker.print(`${SETUP_COMPLETE_MESSAGE}\r\n\x1b[?2004h> `)
    await vi.waitFor(() => expect(worker.onHandedOver).toHaveBeenCalledWith('brief delivered'))
    expect(worker.setup.state).toBe('succeeded')
  })

  it('fails the start, typing nothing, when Setup fails', async () => {
    vi.useFakeTimers()
    const worker = terminalStart()
    worker.print(`${SETUP_FAILED_MESSAGE_PREFIX}1); skipping agent startup.\r\n\x1b]133;D;1\x07$ `)
    await expect(worker.start).rejects.toThrow('Setup failed, so its agent never started.')
    expect(worker.setup.state).toBe('failed')
    expect(worker.onSetupFailed).toHaveBeenCalled()
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it.each(['within the budget', 'past the budget'])(
    'fails the start, typing nothing, when the wrapper is interrupted %s',
    async (when) => {
      vi.useFakeTimers()
      const worker = terminalStart()
      const exited = "The agent's launch command exited before the agent was ready."
      if (when === 'past the budget') {
        await vi.advanceTimersByTimeAsync(BUDGET_MS)
        expect(await worker.start).toMatchObject({ stage: 'awaiting_agent' })
        worker.print('^C\x1b]133;D;130\x07$ ')
        await vi.advanceTimersByTimeAsync(5_000)
        expect(worker.fail).toHaveBeenCalledWith(
          expect.objectContaining({ message: expect.stringContaining(exited) }),
          'agent_readiness'
        )
      } else {
        const failed = expect(worker.start).rejects.toThrow(exited)
        worker.print('^C\x1b]133;D;130\x07$ ')
        await vi.advanceTimersByTimeAsync(5_000)
        await failed
      }
      expect(worker.handOver).not.toHaveBeenCalled()
    }
  )

  it('hands over when the first agent paint ends in a long run of blanks', async () => {
    vi.useFakeTimers()
    const worker = terminalStart()
    worker.print(`${SETUP_COMPLETE_MESSAGE}\r\n`)
    worker.print(`> hello${' '.repeat(5_000)}`)
    expect(await worker.start).toBe('brief delivered')
  })

  it('hands over at once to an agent outside the startup terminal, which no wrapper holds', async () => {
    vi.useFakeTimers()
    const worker = terminalStart({ inStartupTerminal: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.handOver).toHaveBeenCalledTimes(1)
    expect(await worker.start).toBe('brief delivered')
  })

  it('types nothing when the window reloads while Setup runs', async () => {
    vi.useFakeTimers()
    const worker = terminalStart({ reload: true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.setup.state).toBe('running')
  })
})

describe('a structured worker start behind wait-for-setup', () => {
  it('hands over at once when Setup succeeds within the budget', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(1_000)
    worker.exitSetup(0)
    expect(await worker.start).toBe('brief delivered')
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

  it('keeps starting past the budget and hands over once Setup succeeds', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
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

  it('fails the start when Setup fails after the budget', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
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
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
    expect(await worker.start).toMatchObject({ state: 'starting' })

    await vi.advanceTimersByTimeAsync(SETUP_LIMIT_MS - BUDGET_MS - 1)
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

  it('fails the start, sending nothing, when Orca loses sight of Setup after the budget', async () => {
    vi.useFakeTimers()
    const worker = structuredStart()
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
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
