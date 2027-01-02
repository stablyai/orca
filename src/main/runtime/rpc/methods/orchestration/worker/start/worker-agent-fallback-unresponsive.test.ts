import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  approvalRestFence,
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStop
} from '../../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import {
  planWorkerAgentFallback,
  workerAgentFallbackHandOff
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { observeWorker } from '../../../../../orchestration/workers/turn-stops/worker-presence-report'
import { listedFallbackWorker, movedTo } from './worker-agent-fallback-move.test-fixture'
import { reportWorkerModelWait } from '../../../../../orchestration/workers/turn-stops/worker-model-wait-report'
import { observeWorkerEnd } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'

describe('worker fallback agents when the agent stops answering', () => {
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

  it.each([
    ['could not start', 'providerStartFailed', 'start-failed'],
    ['is not installed', 'cliMissing', 'start-failed'],
    ['ended mid-turn', 'providerExited', 'crashed'],
    ['found its provider busy', 'providerUnavailable', 'provider-unavailable']
  ])('moves a chat worker whose agent %s', async (_name, kind, trigger) => {
    const { fixture, deps, start } = listedWorker()
    const first = await start()
    const usualReport = stopReportId(first.dispatchId, 'request')
    const stop: WorkerTurnStop = {
      from: 'term_worker_1',
      reason: 'errored',
      lastOutput: undefined,
      requestError: { text: 'The agent failed.', kind, facts: {} }
    }
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!

    expect(sendWorkerReport(fixture.db, { kind: 'local', dispatch }, stop, usualReport, deps)).toBe(
      true
    )

    expect(await movedTo(fixture, first)).toMatchObject({
      agent: 'claude',
      fallbackAgents: ['gemini'],
      agentFallback: { trigger, ran: ['codex', 'claude'] }
    })
    expect(fixture.db.inbox.getMessageById(usualReport)).toBeUndefined()
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).toBe('stopped')
  })

  it('moves a worker silent with no tool running, never one whose tool runs quietly', async () => {
    const { fixture, deps, start } = listedWorker()
    const first = await start()
    const target = {
      kind: 'local' as const,
      dispatch: fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    }
    const notice = {
      from: 'term_worker_1',
      stretchKey: 'turn-1',
      waitedMs: 15 * 60_000,
      onStallRecorded: () => {}
    }

    // A long tool run is told to the coordinator, and the worker keeps running.
    expect(
      reportWorkerModelWait(
        fixture.db,
        target,
        { ...notice, kind: 'tool-quiet', toolName: 'bash' },
        deps
      )
    ).toBe(true)
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).not.toBe(
      'stopped'
    )
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)

    expect(reportWorkerModelWait(fixture.db, target, { ...notice, kind: 'waiting' }, deps)).toBe(
      true
    )
    expect(await movedTo(fixture, first)).toMatchObject({
      agent: 'claude',
      agentFallback: { trigger: 'hung' }
    })
    expect(
      fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, 'model-waiting:turn-1'))
    ).toBeUndefined()
  })

  it('keeps a worker whose provider retried in the turn, or whose output resumed before the move', async () => {
    const { fixture, deps, start } = listedWorker()
    const retrying = await start()
    const resumed = await start()
    const target = (dispatchId: string) => ({
      kind: 'local' as const,
      dispatch: fixture.db.dispatches.getDispatchContextById(dispatchId)!
    })
    const notice = { from: 'term_worker_1', kind: 'waiting' as const, waitedMs: 10 * 60_000 }

    reportWorkerModelWait(
      fixture.db,
      target(retrying.dispatchId),
      { ...notice, stretchKey: 'turn-r', lastSeen: 'Retrying in 30s', onStallRecorded: () => {} },
      deps
    )
    let clear = () => {}
    reportWorkerModelWait(
      fixture.db,
      target(resumed.dispatchId),
      { ...notice, stretchKey: 'turn-s', onStallRecorded: (done) => (clear = done) },
      deps
    )
    // Output arrives before the queued move runs.
    clear()

    await vi.waitFor(() =>
      expect(
        fixture.db.inbox.getMessageById(stopReportId(resumed.dispatchId, 'model-waiting:turn-s'))
      ).toBeDefined()
    )
    expect(
      fixture.db.inbox.getMessageById(stopReportId(retrying.dispatchId, 'model-waiting:turn-r'))
    ).toBeDefined()
    for (const { dispatchId, taskId } of [retrying, resumed]) {
      expect(fixture.db.workerDispatches.getWorkerDispatch(dispatchId)?.state).not.toBe('stopped')
      expect(fixture.db.dispatches.getDispatchContext(taskId)?.id).toBe(dispatchId)
    }
  })

  it('starts the next agent for a worker whose agent ended mid-turn, never one that ended at rest', async () => {
    const { fixture, deps, start } = listedWorker()
    const crashed = await start()
    const rested = await start()
    const prompted = await start()
    const approving = await start()
    const end = (dispatchId: string) =>
      observeWorkerEnd(
        fixture.db,
        fixture.runtime.parts.host.getRuntimeId(),
        fixture.db.dispatches.getDispatchContextById(dispatchId)!,
        {
          fence: `pty:${dispatchId}`,
          from: 'term_worker',
          error: 'The worker exited',
          options: { workerProcessExited: true, terminationReason: 'exited' },
          processExited: true,
          gone: { reason: 'exited', cause: 'its agent exited', lastOutput: undefined }
        },
        deps
      )
    observeWorker(
      fixture.db,
      {
        kind: 'local',
        dispatch: fixture.db.dispatches.getDispatchContextById(crashed.dispatchId)!
      },
      { presence: 'working' },
      deps
    )
    const prompt = (dispatchId: string, fence: string) =>
      observeWorker(
        fixture.db,
        { kind: 'local', dispatch: fixture.db.dispatches.getDispatchContextById(dispatchId)! },
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: fence,
          rest: { from: 'term_worker', reason: 'needs-input', lastOutput: undefined }
        },
        deps
      )
    prompt(prompted.dispatchId, 'pty:1')
    prompt(approving.dispatchId, approvalRestFence('pty:1', 'approval-1'))

    end(crashed.dispatchId)
    end(rested.dispatchId)
    end(prompted.dispatchId)
    end(approving.dispatchId)

    expect(await movedTo(fixture, crashed)).toMatchObject({
      agent: 'claude',
      agentFallback: { fromDispatchId: crashed.dispatchId, trigger: 'crashed' }
    })
    // An approval holds its turn open; any other prompt may follow a finished one.
    expect(await movedTo(fixture, approving)).toMatchObject({
      agentFallback: { fromDispatchId: approving.dispatchId, trigger: 'crashed' }
    })
    expect(fixture.db.dispatches.getDispatchContext(prompted.taskId)?.id).toBe(prompted.dispatchId)
    expect(fixture.db.dispatches.getDispatchContext(rested.taskId)?.id).toBe(rested.dispatchId)
    expect(fixture.db.dispatches.getDispatchContextById(rested.dispatchId)?.status).toBe('failed')
  })

  it('leaves a refused message, a failed response and a worker at the end of its list alone', async () => {
    const { fixture, start } = listedWorker(['claude'])
    const first = await start()
    const handOff = (dispatchId: string, kind: string) =>
      workerAgentFallbackHandOff(fixture.runtime)(
        fixture.db,
        fixture.db.dispatches.getDispatchContextById(dispatchId)!,
        {
          from: 'term_worker',
          reason: 'errored',
          lastOutput: undefined,
          requestError: { text: 'failed', kind, facts: {} }
        },
        () => true
      )
    expect(handOff(first.dispatchId, 'providerRejected')).toBe(false)
    expect(handOff(first.dispatchId, 'providerResponseFailed')).toBe(false)
    expect(handOff(first.dispatchId, 'providerSafetyStopped')).toBe(false)

    expect(handOff(first.dispatchId, 'providerExited')).toBe(true)
    await movedTo(fixture, first)
    // The worker on its last agent has no list left, so another crash is reported as before.
    const last = fixture.db.dispatches.getDispatchContext(first.taskId)!
    expect(handOff(last.id, 'providerExited')).toBe(false)
  })

  it('never moves a worker whose end broke the circuit', async () => {
    const { fixture, start } = listedWorker()
    const first = await start()
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    fixture.db.dispatchCompletion.failDispatch(first.dispatchId, 'The worker exited', {
      workerProcessExited: true
    })
    const crash = (settled: 'failed' | 'circuit_broken'): WorkerTurnStop => ({
      from: 'term_worker_1',
      reason: 'exited',
      midTurn: true,
      settled,
      lastOutput: undefined
    })
    expect(planWorkerAgentFallback(fixture.db, dispatch, crash('failed'))).toMatchObject({
      ended: true,
      trigger: 'crashed'
    })
    expect(planWorkerAgentFallback(fixture.db, dispatch, crash('circuit_broken'))).toBeNull()
  })
})
