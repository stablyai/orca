import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalWait
} from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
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
import { cancelWorkerStartWait } from './worker-start-waits'
import { RETAINED_PROCESS_CHANGED_ERROR } from './retained-terminal-readiness'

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

function createRetainedHarness(
  options: {
    reusesTerminal?: boolean
    initialStatus?: RuntimeTerminalAgentStatus
    liveness?: 'live' | 'exited' | 'unverifiable'
  } = {}
) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-retained-ready-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const runId = db.createRun({
    objective: 'follow-up',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const task = db.createTask({ runId, spec: 'follow-up brief' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  cleanups.push(() => {
    cancelWorkerStartWait(dispatch.id)
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  let processIncarnation = 'pty-1:inc-1'
  let liveness: 'live' | 'exited' | 'unverifiable' = options.liveness ?? 'live'
  let agentStatus: RuntimeTerminalAgentStatus = options.initialStatus ?? {
    handle: 'term_1',
    isRunningAgent: true,
    status: 'working'
  }
  const pendingWaits = new Set<(result: RuntimeTerminalWait) => void>()

  const runtime = {
    getTerminalPtyIdForHandle: () => 'pty-1',
    getTerminalProcessIncarnation: () => processIncarnation,
    getTerminalLivenessVerdict: () => ({ status: liveness }),
    getTerminalAgentStatus: vi.fn(async () => agentStatus),
    readTerminal: vi.fn(async () => ({ lines: [] })),
    notifyMessageArrived: vi.fn(),
    waitForTerminal: (
      _handle: string,
      waitOptions?: { signal?: AbortSignal; timeoutMs?: number }
    ) =>
      new Promise<RuntimeTerminalWait>((resolve, reject) => {
        if (waitOptions?.signal?.aborted) {
          reject(new Error('request_aborted'))
          return
        }
        const onReady = (result: RuntimeTerminalWait) => {
          cleanup()
          resolve(result)
        }
        const onAbort = () => {
          cleanup()
          reject(new Error('request_aborted'))
        }
        const timer =
          waitOptions?.timeoutMs && waitOptions.timeoutMs > 0
            ? setTimeout(() => {
                cleanup()
                reject(new Error('timeout'))
              }, waitOptions.timeoutMs)
            : undefined
        const cleanup = () => {
          pendingWaits.delete(onReady)
          clearTimeout(timer)
          waitOptions?.signal?.removeEventListener('abort', onAbort)
        }
        pendingWaits.add(onReady)
        waitOptions?.signal?.addEventListener('abort', onAbort, { once: true })
      }),
    waitForFreshWorkerComposer: (
      _handle: string,
      _agent: string,
      timeoutMs: number,
      opts?: { signal?: AbortSignal }
    ) => runtime.waitForTerminal('term_1', { timeoutMs, signal: opts?.signal })
  }

  const handOver = vi.fn(async () => {})
  const bindTerminal = vi.fn()
  const fail = vi.fn(async (error: unknown, failedStage: string) => {
    db.failWorkerStart(
      dispatch.id,
      failedStage,
      error instanceof Error ? error.message : String(error)
    )
  })

  awaitWorkerAgentInBackground({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
    runtime: runtime as unknown as OrcaRuntimeService,
    db,
    dispatchId: dispatch.id,
    terminalHandle: 'term_1',
    readiness: { agent: 'omp', reusesTerminal: options.reusesTerminal ?? true },
    retainedIncarnation: options.reusesTerminal === false ? null : processIncarnation,
    setup: SETUP,
    launchedAt: Date.now(),
    handOver,
    bindTerminal,
    fail
  })

  return {
    db,
    dispatchId: dispatch.id,
    runtime,
    handOver,
    bindTerminal,
    fail,
    becomeReady: () => {
      for (const resolve of Array.from(pendingWaits)) {
        resolve({
          handle: 'term_1',
          condition: 'tui-idle',
          status: 'running',
          exitCode: null,
          satisfied: true
        })
      }
    },
    setProcessIncarnation: (next: string) => {
      processIncarnation = next
    },
    setAgentStatus: (next: RuntimeTerminalAgentStatus) => {
      agentStatus = next
    }
  }
}

describe('retained terminal readiness extension', () => {
  it('keeps waiting past the readiness deadline while the same retained process is working and delivers once when ready', async () => {
    vi.useFakeTimers()
    const worker = createRetainedHarness()

    await vi.advanceTimersByTimeAsync(25 * 60_000)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.fail).not.toHaveBeenCalled()

    worker.setAgentStatus({ handle: 'term_1', isRunningAgent: true, status: 'idle' })
    worker.becomeReady()
    await vi.waitFor(() => expect(worker.handOver).toHaveBeenCalledTimes(1))
    expect(worker.fail).not.toHaveBeenCalled()
  })

  it('refuses delivery without binding when the retained process incarnation changes during the wait', async () => {
    vi.useFakeTimers()
    const worker = createRetainedHarness()

    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')

    worker.setProcessIncarnation('pty-2:inc-2')
    worker.becomeReady()
    await vi.waitFor(() => expect(worker.fail).toHaveBeenCalledTimes(1))
    expect(worker.fail).toHaveBeenCalledWith(
      expect.objectContaining({ message: RETAINED_PROCESS_CHANGED_ERROR }),
      'agent_readiness'
    )
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.bindTerminal).not.toHaveBeenCalled()
  })

  it('fails without extending at the deadline when the process was replaced', async () => {
    vi.useFakeTimers()
    const worker = createRetainedHarness()

    worker.setProcessIncarnation('pty-2:inc-2')
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
    await vi.waitFor(() => expect(worker.fail).toHaveBeenCalledTimes(1))
    expect(worker.fail).toHaveBeenCalledWith(
      expect.objectContaining({ message: RETAINED_PROCESS_CHANGED_ERROR }),
      'agent_readiness'
    )
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.bindTerminal).not.toHaveBeenCalled()
  })

  it('stops extending after two hours even while the agent still reads as working', async () => {
    vi.useFakeTimers()
    const worker = createRetainedHarness()

    await vi.advanceTimersByTimeAsync(119 * 60_000)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await vi.waitFor(() =>
      expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
    )
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.runtime.getTerminalAgentStatus).toHaveBeenCalledTimes(11)
  })

  it('does not deliver if the dispatch is cancelled while waiting past the deadline', async () => {
    vi.useFakeTimers()
    const worker = createRetainedHarness()

    await vi.advanceTimersByTimeAsync(12 * 60_000)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')

    cancelWorkerStartWait(worker.dispatchId)
    await Promise.resolve()
    worker.becomeReady()
    await vi.advanceTimersByTimeAsync(1000)
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.fail).not.toHaveBeenCalled()
  })

  it('still fails fresh launches at the startup deadline even when agent status is working', async () => {
    vi.useFakeTimers()
    const worker = createRetainedHarness({ reusesTerminal: false })

    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
    await vi.waitFor(() =>
      expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
    )
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('still fails a retained terminal at the deadline when it is not verifiably working', async () => {
    vi.useFakeTimers()
    const unverifiedStatus = createRetainedHarness({
      initialStatus: { handle: 'term_1', isRunningAgent: true, status: null }
    })
    const unverifiableLiveness = createRetainedHarness({ liveness: 'unverifiable' })

    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
    await vi.waitFor(() => {
      expect(unverifiedStatus.db.getWorkerDispatch(unverifiedStatus.dispatchId)?.state).toBe(
        'failed'
      )
      expect(
        unverifiableLiveness.db.getWorkerDispatch(unverifiableLiveness.dispatchId)?.state
      ).toBe('failed')
    })
    expect(unverifiedStatus.handOver).not.toHaveBeenCalled()
    expect(unverifiableLiveness.handOver).not.toHaveBeenCalled()
  })
})
