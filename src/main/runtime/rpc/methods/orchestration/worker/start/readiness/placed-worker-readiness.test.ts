import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  SETUP_COMPLETE_MESSAGE,
  SETUP_FAILED_MESSAGE_PREFIX,
  SETUP_WAIT_MESSAGE
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import { SETUP_WAIT_GATE_MAX_MS } from '#shared/agent-launch/startup/setup-wait-output-gate'
import type { WorkerSetupReceipt } from '../placement/worker-placement-topology'
import { handOverWhenReady } from './placed-worker-readiness'
import { watchStructuredWorkerSetup } from './worker-start-structured-setup-gate'

// The wrapper's wait line and `sleep` loop read as an agent at rest, so readiness alone says ready.
vi.mock('../../../../../../terminal/wait/launched-agent-composer-readiness', async (original) => ({
  ...(await original<object>()),
  waitForWorkerAgentReady: vi.fn(async () => ({ satisfied: true, status: 'idle' }))
}))

afterEach(() => {
  vi.useRealTimers()
})

const BUDGET_MS = 60_000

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
    parts: {
      records: { getTerminalPtyIdForHandle: () => 'pty-1' },
      agents: { readLaunchedAgentForeground: async () => 'shell' },
      queries: { readTerminal: () => Promise.reject(new Error('no screen')) },
      output: {
        subscribeToTerminalData: (_ptyId: string, listener: (data: string) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        readRecentTerminalOutput: () => output
      },
      input: {
        waitForTerminal: (
          _handle: string,
          options: { signal?: AbortSignal; outlivesRenderer?: boolean }
        ) =>
          new Promise((_resolve, reject) => {
            if (reload && !options.outlivesRenderer) {
              reject(new Error('terminal_handle_stale'))
            }
            options.signal?.addEventListener('abort', () => reject(new Error('request_aborted')))
          })
      }
    }
  }
  let stage = 'terminal_readying'
  const db = {
    workerStages: {
      recordWorkerStage: ({ stage: next }: { stage: string }) => {
        stage = next
      }
    },
    workerDispatches: { getWorkerDispatch: () => ({ state: 'starting', stage }) }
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

function structuredStart(
  waitForSetupTerminalCompletion: (
    handle: string,
    signal?: AbortSignal
  ) => Promise<{ exitCode?: number | null }>
) {
  const runtime = {
    parts: {
      workspaceCreation: { waitForSetupTerminalCompletion },
      queries: { readTerminal: () => Promise.reject(new Error('no screen')) }
    }
  }
  let stage = 'terminal_readying'
  const db = {
    workerStages: {
      recordWorkerStage: ({ stage: next }: { stage: string }) => {
        stage = next
      }
    },
    workerDispatches: { getWorkerDispatch: () => ({ state: 'starting', stage }) }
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured wait reads only workspaceCreation and queries.
    runtime: runtime as unknown as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structuredSession only needs to be truthy here.
    structuredSession: { identity: { sessionId: 'sess-1' } } as never,
    workerChat: false,
    inStartupTerminal: false,
    setupStage: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait records and reads only the stage faked above.
      db: db as unknown as OrchestrationDb,
      dispatchId: 'dispatch-1',
      worktreeId: 'worktree-1',
      terminalHandle: 'structworker_1',
      setup,
      effects: [{ kind: 'setup', action: 'run', state: 'running', terminalId: 'term_setup' }]
    },
    readiness: { agent: 'antigravity', reusesTerminal: false },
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
  return { start, setup, handOver, onHandedOver, onSetupFailed, fail }
}

describe('a structured worker start behind wait-for-setup', () => {
  it('delivers the brief and exposes exitCode 0 when Setup succeeds', async () => {
    const setup: WorkerSetupReceipt = {
      requested: 'run',
      effective: 'run',
      source: 'repo',
      hookFound: true,
      startupPolicy: 'wait-for-setup',
      state: 'running'
    }
    const watch = watchStructuredWorkerSetup({
      workspaceCreation: { waitForSetupTerminalCompletion: async () => ({ exitCode: 0 }) },
      setup,
      effects: [{ kind: 'setup', action: 'run', state: 'running', terminalId: 'term_setup' }]
    })
    expect(await watch?.within(BUDGET_MS)).toEqual({
      satisfied: true,
      status: 'exited',
      exitCode: 0
    })

    const worker = structuredStart(async () => ({ exitCode: 0 }))
    expect(await worker.start).toBe('brief delivered')
    expect(worker.setup.state).toBe('succeeded')
    expect(worker.handOver).toHaveBeenCalledTimes(1)
    expect(worker.onSetupFailed).not.toHaveBeenCalled()
  })

  it.each([1, 127, -1])(
    'reports the numeric exit code %i when Setup fails instead of a generic exited message',
    async (exitCode) => {
      const worker = structuredStart(async () => ({ exitCode }))
      await expect(worker.start).rejects.toThrow(
        `Setup failed (exit ${exitCode}) before the structured worker started.`
      )
      expect(worker.setup.state).toBe('failed')
      expect(worker.onSetupFailed).toHaveBeenCalledTimes(1)
      expect(worker.handOver).not.toHaveBeenCalled()
    }
  )

  it('distinguishes a closed Setup terminal (exitCode null) from a script exit code', async () => {
    const worker = structuredStart(async () => ({ exitCode: null }))
    await expect(worker.start).rejects.toThrow(
      'Setup terminal closed before the structured worker started.'
    )
    expect(worker.setup.state).toBe('failed')
    expect(worker.onSetupFailed).toHaveBeenCalledTimes(1)
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('preserves the unobserved message when Setup observation fails', async () => {
    const worker = structuredStart(async () => {
      throw new Error('terminal_handle_stale')
    })
    await expect(worker.start).rejects.toThrow(
      'Orca lost sight of Setup (terminal_handle_stale), so it never sent the brief; Setup may still be running.'
    )
    expect(worker.onSetupFailed).toHaveBeenCalledTimes(1)
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('preserves the timeout message when Setup never finishes past the background wait limit', async () => {
    vi.useFakeTimers()
    const worker = structuredStart(
      (_handle, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('request_aborted')), {
            once: true
          })
        })
    )
    await vi.advanceTimersByTimeAsync(BUDGET_MS)
    expect(await worker.start).toMatchObject({ state: 'starting', stage: 'awaiting_agent' })

    await vi.advanceTimersByTimeAsync(SETUP_WAIT_GATE_MAX_MS)
    await vi.waitFor(() =>
      expect(worker.fail).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Setup did not finish before the structured worker started (timeout).'
        })
      )
    )
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('falls back cleanly when exitCode is omitted on an exited gate', async () => {
    const worker = structuredStart(async () => ({}))
    await expect(worker.start).rejects.toThrow(
      'Setup did not finish before the structured worker started (exited).'
    )
    expect(worker.setup.state).toBe('failed')
    expect(worker.onSetupFailed).toHaveBeenCalledTimes(1)
    expect(worker.handOver).not.toHaveBeenCalled()
  })
})
