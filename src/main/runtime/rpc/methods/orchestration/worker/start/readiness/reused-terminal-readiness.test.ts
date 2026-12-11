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
import type { AwaitingWorkerStart } from './worker-start-background-readiness'
import { continueWorkerStartInBackground } from './awaiting-worker-start-receipt'
import { cancelWorkerStartWait } from './worker-start-waits'

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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

function createReusedHarness(
  options: {
    reusesTerminal?: boolean
    initialStatus?: RuntimeTerminalAgentStatus
  } = {}
) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-reused-ready-'))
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

  let agentStatus: RuntimeTerminalAgentStatus = options.initialStatus ?? {
    handle: 'term_1',
    isRunningAgent: true,
    status: 'working'
  }
  const pendingWaits = new Set<(result: RuntimeTerminalWait) => void>()

  const runtime = {
    getTerminalPtyIdForHandle: () => 'pty-1',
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

  const receipt = continueWorkerStartInBackground({
    runId,
    taskId: task.id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes these back.
    launch: {} as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes these back.
    mode: {} as never,
    timeoutMs: 60_000,
    effects: [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only the terminal methods faked above.
    runtime: runtime as unknown as OrcaRuntimeService,
    db,
    dispatchId: dispatch.id,
    terminalHandle: 'term_1',
    readiness: { agent: 'omp', reusesTerminal: options.reusesTerminal ?? true },
    setup: SETUP,
    launchedAt: Date.now(),
    handOver,
    bindTerminal,
    fail
  })

  return {
    db,
    dispatchId: dispatch.id,
    receipt,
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
    setAgentStatus: (next: RuntimeTerminalAgentStatus) => {
      agentStatus = next
    }
  }
}

describe('reused terminal readiness extension', () => {
  it('tells the coordinator a reused terminal mid-turn is waited on up to the cap, a fresh launch only to its deadline', async () => {
    const reused = await createReusedHarness().receipt
    const fresh = await createReusedHarness({ reusesTerminal: false }).receipt
    const keepsWaiting =
      'Orca keeps waiting while this same process is still mid-turn, up to 2 h in all'
    expect(JSON.stringify(reused)).toContain(keepsWaiting)
    expect(JSON.stringify(fresh)).not.toContain(keepsWaiting)
    expect(JSON.stringify(fresh)).toContain("the start fails and you're told then")
  })

  it('keeps waiting past the readiness deadline while the same reused process is working and delivers once when ready', async () => {
    vi.useFakeTimers()
    const worker = createReusedHarness()

    await vi.advanceTimersByTimeAsync(25 * 60_000)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.fail).not.toHaveBeenCalled()

    worker.setAgentStatus({ handle: 'term_1', isRunningAgent: true, status: 'idle' })
    worker.becomeReady()
    await vi.waitFor(() => expect(worker.handOver).toHaveBeenCalledTimes(1))
    expect(worker.fail).not.toHaveBeenCalled()
  })

  it('stops extending after two hours even while the agent still reads as working', async () => {
    vi.useFakeTimers()
    const worker = createReusedHarness()

    await vi.advanceTimersByTimeAsync(119 * 60_000)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('starting')

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await vi.waitFor(() =>
      expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
    )
    expect(worker.handOver).not.toHaveBeenCalled()
    expect(worker.runtime.getTerminalAgentStatus).toHaveBeenCalledTimes(11)
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.last_error).toBe(
      "Its agent wasn't ready within 2 h, so Orca never typed its brief."
    )
  })

  it('names the total wait when a reused terminal stops working after an extension', async () => {
    vi.useFakeTimers()
    const worker = createReusedHarness()

    await vi.advanceTimersByTimeAsync(15 * 60_000)
    worker.setAgentStatus({ handle: 'term_1', isRunningAgent: true, status: 'idle' })
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    await vi.waitFor(() =>
      expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
    )
    expect(worker.db.getWorkerDispatch(worker.dispatchId)?.last_error).toBe(
      "Its agent wasn't ready within 20 min, so Orca never typed its brief."
    )
  })

  it('does not deliver if the dispatch is cancelled while waiting past the deadline', async () => {
    vi.useFakeTimers()
    const worker = createReusedHarness()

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
    const worker = createReusedHarness({ reusesTerminal: false })

    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
    await vi.waitFor(() =>
      expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
    )
    expect(worker.handOver).not.toHaveBeenCalled()
  })

  it('still fails a reused terminal at the deadline when it is not verifiably working', async () => {
    vi.useFakeTimers()
    const worker = createReusedHarness({
      initialStatus: { handle: 'term_1', isRunningAgent: true, status: null }
    })

    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
    await vi.waitFor(() =>
      expect(worker.db.getWorkerDispatch(worker.dispatchId)?.state).toBe('failed')
    )
    expect(worker.handOver).not.toHaveBeenCalled()
  })
})
