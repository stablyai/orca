import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  stopReportId,
  type WorkerTurnStop
} from '../../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import {
  planWorkerAgentFallback,
  WorkerAgentFallbackHandoffs
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { moveWorkerToFallbackAgent } from './worker-agent-fallback-move'
import { stopWorkerAndHelpers } from '../worker-stop'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { startWithFallback, workerHandles } from './worker-agent-fallback-move.test-fixture'

const limitedStop = (): WorkerTurnStop => ({
  from: 'term_worker_1',
  lastOutput: undefined,
  reason: 'errored',
  requestError: { text: 'Codex hit its usage limit.', kind: 'usageLimitReached', facts: {} }
})

describe('a stop that arrives while a worker moves to a fallback agent', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
    vi.restoreAllMocks()
  })

  it.each([
    ['stops', true],
    ['says it could not confirm the stop of', false]
  ])(
    '%s an unconfirmed replacement when someone stops the worker while it starts',
    async (_name, confirmed) => {
      const fixture = createWorkerReleaseFixture()
      db = fixture.db
      workerHandles(fixture)
      const first = await startWithFallback(fixture, { fallbackAgents: ['claude', 'gemini'] })
      const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
      const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
      const { input, tabClose } = fixture.runtime.parts
      const prompt = vi.mocked(input.sendTerminalAgentPrompt)
      const send = prompt.getMockImplementation()!
      prompt.mockImplementationOnce(async (...args) => {
        await stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
        if (!confirmed) {
          vi.mocked(tabClose.closeTerminal).mockRejectedValue(new Error('no answer'))
        }
        // Enter was held back, so no turn start can be seen.
        return {
          ...(await send(...args)),
          prompt: {
            requestId: 'request-1',
            stages: ['input_accepted'],
            provider: 'claude',
            observation: 'supported',
            processIncarnation: 'pty-worker',
            generation: 1,
            baselineWorkingSequence: 0,
            submit: { pastedAt: 1, withheldFor: 'terminal-input' }
          }
        }
      })
      const report = vi.fn(() => true)
      await moveWorkerToFallbackAgent(fixture.runtime, {
        ...plan,
        report,
        deliver: (write) => write()
      })
      const replacement = fixture.db.dispatches.getDispatchContext(first.taskId)!.id
      expect(replacement).not.toBe(first.dispatchId)
      const state = fixture.db.workerDispatches.getWorkerDispatch(replacement)?.state
      const escalation = fixture.db.inbox.getMessageById(
        stopReportId(first.dispatchId, 'agent-fallback-failed')
      )
      if (confirmed) {
        expect(state).toBe('stopped')
        expect(report).toHaveBeenCalledTimes(1)
        expect(escalation).toBeUndefined()
      } else {
        expect(state).not.toBe('stopped')
        expect(fixture.db.workerStops.isWorkerStopRequested(replacement)).toBe(true)
        expect(escalation?.body).toContain(`Dispatch ${replacement} may still be running`)
      }
    }
  )

  it('starts no further agent when the replacement of a worker someone stopped fails to start', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude', 'gemini'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    vi.mocked(fixture.runtime.parts.input.waitForTerminal).mockImplementationOnce(
      async (handle) => {
        await stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
        return { handle, condition: 'tui-idle', satisfied: false, status: 'exited', exitCode: 1 }
      }
    )
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report: () => true,
      deliver: (write) => write()
    })
    const latest = () => fixture.db.dispatches.getDispatchContext(first.taskId)!.id
    const replacement = latest()
    expect(replacement).not.toBe(first.dispatchId)
    // The failed replacement's own move ends in its usual report.
    await vi.waitFor(() =>
      expect(
        fixture.db.db
          .prepare(`SELECT id FROM messages WHERE payload LIKE '%"dispatchId":"' || ? || '"%'`)
          .all(replacement)
      ).toHaveLength(1)
    )
    expect(latest()).toBe(replacement)
  })

  it('answers a newer stop later when its Dispatch cannot be read as the retry settles', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        fixture.db.workerStops.beginWorkerStop(first.dispatchId, 'epoch')
        move.report()
      })
      const firstReport = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
      const newerReport = vi.fn(() => true)
      handoffs.handOff(fixture.db, dispatch, limitedStop(), firstReport)
      await vi.waitFor(() => expect(firstReport).toHaveBeenCalledTimes(1))
      const newer = { generation: 2, current: () => 2 }
      handoffs.handOff(fixture.db, dispatch, limitedStop(), newerReport, undefined, newer)
      const read = vi
        .spyOn(fixture.db.dispatches, 'getDispatchContextById')
        .mockImplementation(() => {
          throw new Error('database is locked')
        })
      await vi.advanceTimersByTimeAsync(30_000)
      expect(firstReport).toHaveBeenCalledTimes(2)
      expect(newerReport).not.toHaveBeenCalled()
      read.mockRestore()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(newerReport).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers a later silent stretch once the report of the first one is written', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        move.report()
      })
      const silent = (hungStretch: string): WorkerTurnStop => ({
        from: 'term_worker_1',
        reason: 'errored',
        lastOutput: undefined,
        hung: true,
        hungStretch
      })
      const firstReport = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
      const [again, later] = [vi.fn(() => true), vi.fn(() => true)]
      handoffs.handOff(fixture.db, dispatch, silent('one'), firstReport)
      await vi.waitFor(() => expect(firstReport).toHaveBeenCalledTimes(1))
      handoffs.handOff(fixture.db, dispatch, silent('two'), later)
      handoffs.handOff(fixture.db, dispatch, silent('one'), again)
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1))
      expect(again).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers a stop seen after a reset dropped the mail of the move, and none from before it', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const moving = Promise.withResolvers<void>()
    const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
      await moving.promise
      fixture.db.workerStops.beginWorkerStop(first.dispatchId, 'epoch')
      move.report()
    })
    const [reported, before, after] = [vi.fn(() => true), vi.fn(() => true), vi.fn(() => true)]
    const settledBefore = vi.fn()
    const stopAgain = (generation: number, report: () => boolean, stored?: () => void) =>
      handoffs.handOff(fixture.db, dispatch, limitedStop(), report, stored, {
        generation,
        current: () => generation
      })
    handoffs.handOff(fixture.db, dispatch, limitedStop(), reported)
    stopAgain(2, before, settledBefore)
    handoffs.releaseOwedMail()
    expect(settledBefore).toHaveBeenCalledTimes(1)
    expect(stopAgain(3, after)).toBe(true)
    moving.resolve()
    await vi.waitFor(() => expect(after).toHaveBeenCalledTimes(1))
    expect(reported).not.toHaveBeenCalled()
    expect(before).not.toHaveBeenCalled()
  })
})
