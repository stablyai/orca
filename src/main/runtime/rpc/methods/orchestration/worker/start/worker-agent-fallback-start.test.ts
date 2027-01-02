import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  WorkerAgentFallbackHandoffs,
  planWorkerAgentFallback,
  workerAgentFallbackHandOff
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { reportNeverReadyWorkerStart } from '../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { moveWorkerToFallbackAgent } from './worker-agent-fallback-move'
import { failWorkerStartWithReceipt } from './worker-start-receipt'
import { stopWorkerAndHelpers } from '../worker-stop'
import { startOutcomeReportId } from '../../../../../orchestration/workers/turn-stops/start-outcome-report'
import { listedFallbackWorker, movedTo } from './worker-agent-fallback-move.test-fixture'

type ReceiptFields = Pick<
  Parameters<typeof failWorkerStartWithReceipt>[0],
  'setup' | 'launch' | 'mode'
>

describe('worker fallback agents when the agent cannot start', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
    vi.restoreAllMocks()
  })

  const listedWorker = (fallbackAgents?: string[]) => {
    const listed = listedFallbackWorker(fallbackAgents)
    db = listed.fixture.db
    return listed
  }

  it('starts the next agent when the agent never got ready, never when a person had a screen to answer', async () => {
    const { fixture, start } = listedWorker()
    const silent = await start()
    const screened = await start()
    const neverReady = (dispatchId: string, unresponsive: boolean) => {
      // The fixture's start already ran; this one is still waiting on its agent.
      fixture.db.db
        .prepare(`UPDATE worker_dispatches SET state='starting' WHERE dispatch_id=?`)
        .run(dispatchId)
      const failed = fixture.db.workerDispatches.failWorkerStart(
        dispatchId,
        'agent_readiness',
        'not ready in time'
      )
      reportNeverReadyWorkerStart(
        fixture.db,
        failed,
        'screen',
        () => {},
        unresponsive ? workerAgentFallbackHandOff(fixture.runtime) : undefined
      )
    }

    neverReady(silent.dispatchId, true)
    neverReady(screened.dispatchId, false)

    expect(await movedTo(fixture, silent)).toMatchObject({
      agent: 'claude',
      agentFallback: { trigger: 'start-failed' }
    })
    expect(fixture.db.dispatches.getDispatchContext(screened.taskId)?.id).toBe(screened.dispatchId)
  })

  it('starts the next agent when the agent exits during the start’s own readiness wait', async () => {
    const { fixture, start } = listedWorker()
    vi.mocked(fixture.runtime.parts.input.waitForTerminal).mockResolvedValueOnce({
      handle: 'term_worker_1',
      condition: 'tui-idle',
      satisfied: false,
      status: 'exited',
      exitCode: 1
    })
    const first = await start()
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).toBe('failed')
    expect(await movedTo(fixture, first)).toMatchObject({
      agent: 'claude',
      agentFallback: { fromDispatchId: first.dispatchId, trigger: 'start-failed' }
    })
  })

  it('starts the next agent when a chat agent refuses its first brief on a usage limit', async () => {
    const { fixture, start } = listedWorker()
    const first = await start()
    fixture.db.db
      .prepare(`UPDATE worker_dispatches SET state='starting' WHERE dispatch_id=?`)
      .run(first.dispatchId)
    const refused = (failureKind: string) =>
      new OrchestrationError('dispatch_preamble_undelivered', 'The brief was not delivered.', {
        failureKind
      })
    const receipt = await failWorkerStartWithReceipt({
      runtime: fixture.runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its identity is read on this path.
      structuredSession: { identity: { sessionId: 'chat-1', agent: 'codex' } } as never,
      db: fixture.db,
      runId: fixture.activeRunId,
      taskId: first.taskId,
      dispatchId: first.dispatchId,
      failedStage: 'dispatch_preamble',
      error: refused('usageLimitReached'),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed start only copies these into its receipt.
      ...({ setup: { state: 'not_applicable' }, launch: {}, mode: {} } as unknown as ReceiptFields)
    })
    expect(receipt).toMatchObject({ state: 'failed' })
    expect(await movedTo(fixture, first)).toMatchObject({
      agent: 'claude',
      agentFallback: { fromDispatchId: first.dispatchId, trigger: 'usage-limit' }
    })
  })

  it('blocks a third worker when the replacement exits during a stop', async () => {
    const { fixture, start } = listedWorker(['claude', 'gemini'])
    const first = await start()
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.mocked(fixture.runtime.parts.input.waitForTerminal).mockImplementationOnce(async () => {
      await stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
      return {
        handle: 'term_worker_2',
        condition: 'tui-idle',
        satisfied: false,
        status: 'exited',
        exitCode: 1
      }
    })
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...planWorkerAgentFallback(fixture.db, dispatch, {
        from: 'term_worker_1',
        reason: 'errored',
        lastOutput: undefined,
        requestError: { text: 'Usage limit', kind: 'usageLimitReached', facts: {} }
      })!,
      report: () => true,
      deliver: (write) => write()
    })
    const current = () => fixture.db.dispatches.getDispatchContext(first.taskId)!.id
    const second = current()
    expect(second).not.toBe(first.dispatchId)
    const report = startOutcomeReportId(second)
    await vi.waitFor(() =>
      expect(fixture.db.inbox.getMessageById(report) || current() !== second).toBeTruthy()
    )
    expect(current()).toBe(second)
  })

  it('retains the later stop if its dispatch read fails after the first report succeeds', async () => {
    const { fixture, start } = listedWorker(['claude'])
    const first = await start()
    const stop = {
      from: 'term_worker_1',
      lastOutput: undefined,
      reason: 'errored' as const,
      requestError: {
        text: 'Codex hit its usage limit.',
        kind: 'usageLimitReached' as const,
        facts: {}
      }
    }
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
      fixture.db.workerStops.beginWorkerStop(first.dispatchId, 'epoch')
      move.report()
    })
    const delivered: string[] = []
    let writable = false
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      handoffs.handOff(fixture.db, dispatch, stop, () => {
        if (!writable) {
          return false
        }
        delivered.push('first')
        return true
      })
      handoffs.handOff(
        fixture.db,
        dispatch,
        stop,
        () => {
          delivered.push('later')
          return true
        },
        () => {},
        { generation: 2, current: () => 2 }
      )
      await new Promise<void>((resolve) => setImmediate(resolve))
      writable = true
      vi.spyOn(fixture.db.dispatches, 'getDispatchContextById').mockImplementationOnce(() => {
        throw new Error('database is locked')
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(delivered).toEqual(['first', 'later'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not replace a failed worker stopped before its fallback runs', async () => {
    const { fixture, start } = listedWorker()
    vi.mocked(fixture.runtime.parts.input.waitForTerminal).mockResolvedValueOnce({
      handle: 'term_worker_1',
      condition: 'tui-idle',
      satisfied: false,
      status: 'exited',
      exitCode: 1
    })
    const first = await start()
    await stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
    const current = () => fixture.db.dispatches.getDispatchContext(first.taskId)!.id
    await vi.waitFor(() =>
      expect(
        fixture.db.inbox.getMessageById(startOutcomeReportId(first.dispatchId)) ||
          current() !== first.dispatchId
      ).toBeTruthy()
    )
    expect(current()).toBe(first.dispatchId)
  })

  it('starts no backup while a never-ready agent’s terminal is not confirmed closed', async () => {
    const { fixture, start } = listedWorker()
    const first = await start()
    fixture.db.db
      .prepare(`UPDATE worker_dispatches SET state='starting' WHERE dispatch_id=?`)
      .run(first.dispatchId)
    const failed = fixture.db.workerDispatches.failWorkerStart(
      first.dispatchId,
      'agent_readiness',
      'not ready in time'
    )
    vi.spyOn(fixture.db.terminalReleases, 'requestWorkerTerminalRelease').mockReturnValue({
      disposition: 'retained',
      resource: null,
      reason: 'identity_unproven'
    })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, {
      from: 'term_worker_1',
      reason: 'never-ready',
      lastOutput: undefined,
      agentUnresponsive: true,
      settled: 'failed'
    })!
    expect(plan?.ended).toBe(true)
    expect(failed.state).toBe('failed')
    const report = vi.fn(() => true)
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report,
      deliver: (write) => write()
    })
    expect(report).toHaveBeenCalledTimes(1)
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
  })
})
