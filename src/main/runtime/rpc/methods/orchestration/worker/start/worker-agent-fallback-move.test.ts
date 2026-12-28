import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  presenceReportId,
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStop
} from '../../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import {
  planWorkerAgentFallback,
  workerAgentFallbackHandOff,
  WorkerAgentFallbackHandoffs
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { readWorkerPresence } from '../../../../../orchestration/db/worker-presence/worker-presence-store'
import { observeWorker } from '../../../../../orchestration/workers/turn-stops/worker-presence-report'
import { moveWorkerToFallbackAgent } from './worker-agent-fallback-move'
import { stopWorkerAndHelpers } from '../worker-stop'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import {
  startOptions,
  startWithFallback,
  workerHandles
} from './worker-agent-fallback-move.test-fixture'
import { reportWorkerModelWait } from '../../../../../orchestration/workers/turn-stops/worker-model-wait-report'
import { reportNeverReadyWorkerStart } from '../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { observeWorkerEnd } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'

const usageLimit: Pick<WorkerTurnStop, 'reason' | 'requestError'> = {
  reason: 'errored',
  requestError: { text: 'Codex hit its usage limit.', kind: 'usageLimitReached', facts: {} }
}

function limitedStop(): WorkerTurnStop {
  return { from: 'term_worker_1', lastOutput: undefined, ...usageLimit }
}

describe('worker fallback agents', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
    vi.restoreAllMocks()
  })

  it('moves a limited worker to the next agent, in the same workspace and Task, and records it', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, {
      fallbackAgents: ['codex', 'claude', 'gemini']
    })
    // The agent it starts on is dropped from its own list.
    expect(startOptions(fixture.db, first.dispatchId)).toMatchObject({
      agent: 'codex',
      fallbackAgents: ['claude', 'gemini']
    })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const deps = {
      getDb: () => fixture.db,
      isWaitingForMail: () => false,
      notify: () => {},
      agentFallback: workerAgentFallbackHandOff(fixture.runtime)
    }
    const usualReport = stopReportId(first.dispatchId, 'usage-limit')

    expect(
      sendWorkerReport(
        fixture.db,
        { kind: 'local', dispatch },
        { from: 'term_worker_1', lastOutput: undefined, ...usageLimit },
        usualReport,
        deps
      )
    ).toBe(true)

    await vi.waitFor(() =>
      expect(
        fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, 'agent-fallback'))
      ).toBeDefined()
    )
    expect(fixture.db.inbox.getMessageById(usualReport)).toBeUndefined()
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).toBe('stopped')
    const next = fixture.db.dispatches.getDispatchContext(first.taskId)!
    expect(next.id).not.toBe(first.dispatchId)
    expect(next.retry_of_dispatch_id).toBe(first.dispatchId)
    expect(fixture.db.workerDispatches.getWorkerDispatch(next.id)?.worktree_id).toBe(
      fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.worktree_id
    )
    expect(startOptions(fixture.db, next.id)).toMatchObject({
      agent: 'claude',
      fallbackAgents: ['gemini'],
      agentFallback: {
        fromDispatchId: first.dispatchId,
        fromAgent: 'codex',
        trigger: 'usage-limit',
        ran: ['codex', 'claude']
      }
    })
  })

  it('moves a worker onto each entry’s model and effort, and on again from a moved model', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const opusHigh = { agent: 'claude', model: 'opus', effort: 'high' }
    const sonnet = { agent: 'claude', model: 'sonnet' }
    const first = await startWithFallback(fixture, {
      fallbackAgents: ['claude', 'gemini'],
      fallbackEntries: [opusHigh, sonnet, { agent: 'gemini' }]
    })
    expect(startOptions(fixture.db, first.dispatchId)).toMatchObject({
      fallbackAgents: ['claude', 'gemini'],
      fallbackEntries: [opusHigh, sonnet, { agent: 'gemini' }]
    })
    const moveOn = async (dispatchId: string, from: string) => {
      sendWorkerReport(
        fixture.db,
        { kind: 'local', dispatch: fixture.db.dispatches.getDispatchContextById(dispatchId)! },
        { from, lastOutput: undefined, ...usageLimit },
        stopReportId(dispatchId, 'usage-limit'),
        {
          getDb: () => fixture.db,
          isWaitingForMail: () => false,
          notify: () => {},
          agentFallback: workerAgentFallbackHandOff(fixture.runtime)
        }
      )
      await vi.waitFor(() =>
        expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).not.toBe(dispatchId)
      )
      return fixture.db.dispatches.getDispatchContext(first.taskId)!.id
    }
    const second = await moveOn(first.dispatchId, 'term_worker_1')
    expect(startOptions(fixture.db, second)).toMatchObject({
      agent: 'claude',
      launch: { requested: { model: 'opus', effort: 'high' } },
      fallbackAgents: ['claude', 'gemini'],
      fallbackEntries: [sonnet, { agent: 'gemini' }],
      agentFallback: { ran: ['codex', 'claude:opus@high'] }
    })
    // The model came from its entry, so this worker is not pinned to it.
    const third = await moveOn(second, 'term_worker_2')
    expect(startOptions(fixture.db, third)).toMatchObject({
      agent: 'claude',
      launch: { requested: { model: 'sonnet' } },
      fallbackAgents: ['gemini'],
      agentFallback: { ran: ['codex', 'claude:opus@high', 'claude:sonnet'] }
    })
    expect(JSON.stringify(startOptions(fixture.db, third).launch)).not.toContain('high')
  })

  it('starts a flagless worker on the shared worker list, and never reapplies it on a move', async () => {
    // The bot-chat list differs, so a worker reading it would start on kimi.
    const workerList = ['codex', 'claude', 'gemini']
    const settings = { sharedFallbackAgents: ['kimi'], sharedWorkerFallbackAgents: workerList }
    const store = { getSettings: () => settings, getBots: () => [] }
    const fixture = createWorkerReleaseFixture()
    Object.defineProperty(fixture.runtime.parts.host, 'store', { value: store })
    db = fixture.db
    workerHandles(fixture)
    const moveOn = async (dispatchId: string, from: string, taskId: string) => {
      const deps = {
        getDb: () => fixture.db,
        isWaitingForMail: () => false,
        notify: () => {},
        agentFallback: workerAgentFallbackHandOff(fixture.runtime)
      }
      sendWorkerReport(
        fixture.db,
        { kind: 'local', dispatch: fixture.db.dispatches.getDispatchContextById(dispatchId)! },
        { from, lastOutput: undefined, ...usageLimit },
        stopReportId(dispatchId, 'usage-limit'),
        deps
      )
      await vi.waitFor(() =>
        expect(fixture.db.dispatches.getDispatchContext(taskId)?.id).not.toBe(dispatchId)
      )
      return fixture.db.dispatches.getDispatchContext(taskId)!.id
    }

    const first = await startWithFallback(fixture, {})
    expect(startOptions(fixture.db, first.dispatchId).fallbackAgents).toEqual(['claude', 'gemini'])
    const second = await moveOn(first.dispatchId, 'term_worker_1', first.taskId)
    expect(startOptions(fixture.db, second)).toMatchObject({
      agent: 'claude',
      fallbackAgents: ['gemini']
    })
    const third = await moveOn(second, 'term_worker_2', first.taskId)
    expect(startOptions(fixture.db, third).agent).toBe('gemini')
    expect(startOptions(fixture.db, third).fallbackAgents).toBeUndefined()

    // A worker start cannot pick a Gemini model, so that entry alone never stops a worker.
    Object.assign(settings, {
      sharedWorkerFallbackAgents: ['gemini', 'claude'],
      sharedWorkerFallbackEntries: [{ agent: 'gemini', model: 'gemini-2.5-pro' }, 'claude']
    })
    const unlaunchable = await startWithFallback(fixture, {})
    expect(startOptions(fixture.db, unlaunchable.dispatchId)).toMatchObject({
      fallbackAgents: ['claude']
    })
    expect(startOptions(fixture.db, unlaunchable.dispatchId)).not.toHaveProperty('fallbackEntries')

    const flagged = await startWithFallback(fixture, { fallbackAgents: ['gemini'] })
    expect(startOptions(fixture.db, flagged.dispatchId).fallbackAgents).toEqual(['gemini'])
    const none = await startWithFallback(fixture, { fallbackAgents: [] })
    expect(startOptions(fixture.db, none.dispatchId).fallbackAgents).toBeUndefined()
    const pinned = await startWithFallback(fixture, { model: 'gpt-5.5' })
    expect(startOptions(fixture.db, pinned.dispatchId).fallbackAgents).toBeUndefined()
  })

  it('leaves an ordinary error, an empty list and a named model to the usual report', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const listed = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const plain = await startWithFallback(fixture, {})
    const pinned = await startWithFallback(fixture, {
      fallbackAgents: ['claude'],
      model: 'gpt-5.5'
    })
    const handOff = (dispatchId: string, stop: Pick<WorkerTurnStop, 'reason' | 'requestError'>) =>
      workerAgentFallbackHandOff(fixture.runtime)(
        fixture.db,
        fixture.db.dispatches.getDispatchContextById(dispatchId)!,
        { from: 'term_worker', lastOutput: undefined, ...stop },
        () => true
      )

    expect(
      handOff(listed.dispatchId, {
        reason: 'errored',
        requestError: { text: 'error: build failed', facts: {} }
      })
    ).toBe(false)
    expect(handOff(listed.dispatchId, { reason: 'finished' })).toBe(false)
    expect(handOff(plain.dispatchId, usageLimit)).toBe(false)
    expect(handOff(pinned.dispatchId, usageLimit)).toBe(false)
    for (const { dispatchId } of [listed, plain, pinned]) {
      expect(fixture.db.workerDispatches.getWorkerDispatch(dispatchId)?.state).not.toBe('stopped')
    }
  })

  it('counts a launcher alias as the agent it starts, so the move never starts that agent again', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    vi.spyOn(fixture.runtime.parts.workers, 'resolveOrchestrationAgentLauncher').mockImplementation(
      (selector: string) => (selector === 'mycodex' ? 'codex' : undefined)
    )
    const first = await startWithFallback(fixture, { fallbackAgents: ['mycodex', 'claude'] })
    expect(startOptions(fixture.db, first.dispatchId)).toMatchObject({
      agent: 'codex',
      fallbackAgents: ['claude']
    })
  })

  it('refuses a start whose alias resolves to an agent without the requested model', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    vi.spyOn(fixture.runtime.parts.workers, 'resolveOrchestrationAgentLauncher').mockImplementation(
      (selector: string) => (selector === 'mygemini' ? 'gemini' : undefined)
    )
    const task = fixture.db.tasks.createTask({ spec: 'fallback task', runId: fixture.activeRunId })
    await expect(
      fixture.call('orchestration.workerStart', {
        task: task.id,
        from: 'term_coord',
        agent: 'codex',
        fallbackAgents: ['mygemini'],
        fallbackEntries: [{ agent: 'mygemini', model: 'opus' }]
      })
    ).rejects.toThrow('Fallback agent "mygemini:opus" cannot start')
    expect(fixture.db.dispatches.getDispatchContext(task.id)).toBeUndefined()
  })

  it('refuses a model on a fallback agent whose worker start cannot pick a model', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const task = fixture.db.tasks.createTask({ spec: 'fallback task', runId: fixture.activeRunId })
    await expect(
      fixture.call('orchestration.workerStart', {
        task: task.id,
        from: 'term_coord',
        agent: 'codex',
        fallbackAgents: ['gemini', 'claude'],
        fallbackEntries: [{ agent: 'gemini', model: 'gemini-2.5-pro' }, { agent: 'claude' }]
      })
    ).rejects.toThrow('Fallback agent "gemini:gemini-2.5-pro" cannot start')
    expect(fixture.db.dispatches.getDispatchContext(task.id)).toBeUndefined()
  })

  it('leaves a worker someone else stopped before the move began where it is', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    expect(plan).not.toBeNull()
    await stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
    const report = vi.fn(() => true)
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report,
      deliver: (write) => write()
    })
    expect(report).toHaveBeenCalledTimes(1)
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
  })

  it('leaves a worker that resumed after its stop running, and stops nothing', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const target = {
      kind: 'local' as const,
      dispatch: fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    }
    const deps = {
      getDb: () => fixture.db,
      isWaitingForMail: () => false,
      notify: () => {},
      agentFallback: workerAgentFallbackHandOff(fixture.runtime)
    }
    observeWorker(
      fixture.db,
      target,
      {
        presence: 'at-rest',
        fence: 'turn:1',
        rest: { from: 'term_worker_1', lastOutput: undefined, ...usageLimit, reason: 'errored' },
        legacyStopKey: 'usage-limit'
      },
      deps
    )
    // The worker resumes before the move runs.
    observeWorker(fixture.db, target, { presence: 'working', newTurn: true }, deps)
    // The usual report of the rest goes out in place of the move.
    await vi.waitFor(() =>
      expect(fixture.db.inbox.getMessageById(presenceReportId(first.dispatchId, 1))).toBeDefined()
    )
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).not.toBe(
      'stopped'
    )
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
  })

  it('starts no backup while a helper’s stop is unconfirmed, and tells the coordinator', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    const listHelpers = fixture.db.workerStops.listHelperDispatchIds.bind(fixture.db.workerStops)
    vi.spyOn(fixture.db.workerStops, 'listHelperDispatchIds').mockImplementation((creator) =>
      creator === first.dispatchId ? ['helper-unreachable'] : listHelpers(creator)
    )
    const terminals = vi.mocked(fixture.runtime.parts.launches.createTerminal)
    const startsBefore = terminals.mock.calls.length
    const report = vi.fn(() => true)
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report,
      deliver: (write) => write()
    })
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).toBe('stopped')
    expect(terminals.mock.calls.length).toBe(startsBefore)
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
    const escalation = fixture.db.inbox.getMessageById(
      stopReportId(first.dispatchId, 'agent-fallback-helpers')
    )
    expect(escalation?.body).toContain('helper-unreachable: unconfirmed')
    expect(escalation?.body).toContain(`--retry-of ${first.dispatchId}`)
    expect(report).not.toHaveBeenCalled()
  })

  it('escalates with the failed fallback Dispatch to retry, and starts no later agent', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude', 'gemini'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    const terminals = vi.mocked(fixture.runtime.parts.launches.createTerminal)
    const startsBefore = terminals.mock.calls.length
    terminals.mockRejectedValueOnce(new Error('terminal could not open'))
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report: () => true,
      deliver: (write) => write()
    })
    expect(terminals.mock.calls.length).toBe(startsBefore + 1)
    expect(
      fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, 'agent-fallback'))
    ).toBeUndefined()
    const attempted = fixture.db.dispatches.getDispatchContext(first.taskId)!.id
    expect(attempted).not.toBe(first.dispatchId)
    const escalation = fixture.db.inbox.getMessageById(
      stopReportId(first.dispatchId, 'agent-fallback-failed')
    )
    expect(escalation?.body).toContain(
      `worker-start --task ${first.taskId} --retry-of ${attempted} --agent`
    )
    expect(escalation?.body).not.toContain(`--retry-of ${first.dispatchId}`)
  })

  it('tells the coordinator to ask the user, not retry, when the fallback start broke the circuit', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    fixture.db.db
      .prepare('UPDATE dispatch_contexts SET failure_count = 2 WHERE id = ?')
      .run(first.dispatchId)
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    vi.mocked(fixture.runtime.parts.launches.createTerminal).mockRejectedValueOnce(
      new Error('no terminal')
    )
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report: () => true,
      deliver: (write) => write()
    })
    const attempted = fixture.db.dispatches.getDispatchContext(first.taskId)!
    expect(attempted.id).not.toBe(first.dispatchId)
    expect(attempted.status).toBe('circuit_broken')
    const escalation = fixture.db.inbox.getMessageById(
      stopReportId(first.dispatchId, 'agent-fallback-failed')
    )
    expect(escalation?.body).toContain('circuit breaker')
    expect(escalation?.body).not.toContain('--retry-of')
  })

  it('keeps the escalation owed when its mail cannot be written', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    vi.mocked(fixture.runtime.parts.launches.createTerminal).mockRejectedValueOnce(
      new Error('no terminal')
    )
    const id = stopReportId(first.dispatchId, 'agent-fallback-failed')
    const insertMessage = fixture.db.messages.insertMessage.bind(fixture.db.messages)
    const insert = vi.spyOn(fixture.db.messages, 'insertMessage').mockImplementation((message) => {
      if (message.id === id) {
        throw new Error('database is locked')
      }
      return insertMessage(message)
    })
    const writes: (() => boolean)[] = []
    const report = vi.fn(() => true)
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report,
      deliver: (write) => {
        writes.push(write)
        return write()
      }
    })
    expect(writes).toHaveLength(1)
    expect(fixture.db.inbox.getMessageById(id)).toBeUndefined()
    insert.mockRestore()
    expect(writes[0]()).toBe(true)
    expect(fixture.db.inbox.getMessageById(id)).toBeDefined()
    expect(report).not.toHaveBeenCalled()
  })

  it('drops owed mail when a reset clears the mailbox', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const write = vi.fn(() => false)
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        move.deliver(write)
      })
      const stored = vi.fn()
      const report = () => true
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), report, stored)).toBe(true)
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      handoffs.releaseOwedMail()
      // Settled on disk too, so a restart does not send the old stop.
      expect(stored).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(5 * 30_000)
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps owed mail after the fast retries run out, until it is written', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let writable = false
      const write = vi.fn(() => writable)
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        move.deliver(write)
      })
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true)).toBe(true)
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      const calls = write.mock.calls.length
      expect(calls).toBeGreaterThan(21)
      writable = true
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(write.mock.results.at(-1)?.value).toBe(true)
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(write.mock.calls.length).toBe(calls + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops the mail of a move still running when a reset clears the mailbox', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let started!: () => void
      const starting = new Promise<void>((resolve) => (started = resolve))
      let moving = false
      const write = vi.fn(() => false)
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        moving = true
        await starting
        move.deliver(write)
      })
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true)).toBe(true)
      await vi.waitFor(() => expect(moving).toBe(true))
      handoffs.releaseOwedMail()
      // Still running: the same stop seen again stays quiet.
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true)).toBe(true)
      started()
      await vi.advanceTimersByTimeAsync(5 * 30_000)
      expect(write).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps retrying the usual report a refused move falls back to until its mail is written', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      let moves = 0
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        moves += 1
        move.report()
      })
      const report = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), report)).toBe(true)
      await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1))
      // Still owed: the same stop seen again stays quiet rather than starting a second move.
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true)).toBe(true)
      await new Promise((resolve) => setImmediate(resolve))
      expect(moves).toBe(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(report).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the stop pending on disk until the move’s mail is written', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let writable = false
      const write = vi.fn(() => writable)
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        move.deliver(write)
      })
      const stored = vi.fn()
      const deps = {
        getDb: () => fixture.db,
        isWaitingForMail: () => false,
        notify: () => {},
        agentFallback: handoffs.handOff.bind(handoffs)
      }
      const id = stopReportId(first.dispatchId, 'usage-limit')
      expect(
        sendWorkerReport(fixture.db, { kind: 'local', dispatch }, limitedStop(), id, deps, stored)
      ).toBe(true)
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      expect(stored).not.toHaveBeenCalled()
      writable = true
      await vi.advanceTimersByTimeAsync(30_000)
      expect(write.mock.results.at(-1)?.value).toBe(true)
      expect(stored).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts nothing in place of a worker someone stops while the move is stopping it', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    const { closeTerminal } = fixture.runtime.parts.tabClose
    const close = vi.mocked(closeTerminal).getMockImplementation()!
    let closing!: () => void
    const reached = new Promise<void>((resolve) => (closing = resolve))
    let proceed!: () => void
    const paused = new Promise<void>((resolve) => (proceed = resolve))
    vi.mocked(closeTerminal).mockImplementationOnce(async (...args) => {
      closing()
      await paused
      return close(...args)
    })
    const report = vi.fn(() => true)
    const moving = moveWorkerToFallbackAgent(fixture.runtime, {
      ...plan,
      report,
      deliver: (write) => write()
    })
    await reached
    const stopping = stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
    proceed()
    expect(await stopping).toMatchObject({ state: 'stopped' })
    await moving
    expect(report).toHaveBeenCalledTimes(1)
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
  })

  it.each([
    ['stops the replacement', false],
    ['warns of a replacement whose stop is unconfirmed', true]
  ])('%s when someone stops the worker while it starts', async (_name, unconfirmed) => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const plan = planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!
    const terminals = vi.mocked(fixture.runtime.parts.launches.createTerminal)
    const create = terminals.getMockImplementation()!
    terminals.mockImplementationOnce(async (...args) => {
      await stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
      if (unconfirmed) {
        vi.mocked(fixture.runtime.parts.tabClose.closeTerminal).mockRejectedValue(new Error('busy'))
      }
      return create(...args)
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
    expect(state === 'stopped').toBe(!unconfirmed)
    expect(report).toHaveBeenCalledTimes(unconfirmed ? 0 : 1)
    const mail = (kind: string) =>
      fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, kind))?.body
    expect(mail('agent-fallback')).toBeUndefined()
    const warning = mail('agent-fallback-failed') ?? ''
    expect(warning.includes(`Dispatch ${replacement} may still`)).toBe(unconfirmed)
  })

  it('starts no backup beside an abandoned helper, whose agent may still run', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const helper = await startWithFallback(fixture, {})
    fixture.db.db
      .prepare("UPDATE worker_dispatches SET state = 'abandoned' WHERE dispatch_id = ?")
      .run(helper.dispatchId)
    const listHelpers = fixture.db.workerStops.listHelperDispatchIds.bind(fixture.db.workerStops)
    vi.spyOn(fixture.db.workerStops, 'listHelperDispatchIds').mockImplementation((creator) =>
      creator === first.dispatchId ? [helper.dispatchId] : listHelpers(creator)
    )
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    await moveWorkerToFallbackAgent(fixture.runtime, {
      ...planWorkerAgentFallback(fixture.db, dispatch, limitedStop())!,
      report: () => true,
      deliver: (write) => write()
    })
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
    expect(
      fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, 'agent-fallback-helpers'))
        ?.body
    ).toContain(`${helper.dispatchId}: abandoned`)
  })

  it('moves a worker whose model only came with its bot chat, which nobody pinned', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'], model: 'gpt-5.5' })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    expect(planWorkerAgentFallback(fixture.db, dispatch, limitedStop())).toBeNull()
    fixture.db.db
      .prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?')
      .run(
        JSON.stringify({ ...startOptions(fixture.db, first.dispatchId), modelFromBotChat: true }),
        first.dispatchId
      )
    expect(planWorkerAgentFallback(fixture.db, dispatch, limitedStop())).toMatchObject({
      candidates: [{ agent: 'claude' }]
    })
  })

  it('retries a stop whose row could not be settled, instead of ending the host', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const write = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
      const stored = vi.fn(() => {
        if (stored.mock.calls.length === 1) {
          throw new Error('database is locked')
        }
      })
      const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
        move.deliver(write)
      })
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true, stored)).toBe(true)
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(stored).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(stored).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers a newer stop once the move ends without replacing the worker', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, { fallbackAgents: ['claude'] })
    const dispatch = fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
      // The worker ended before the move could stop it.
      fixture.db.workerStops.beginWorkerStop(first.dispatchId, 'epoch')
      move.report()
    })
    const report = vi.fn(() => true)
    const stored = vi.fn()
    handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true)
    const newer = { generation: 2, current: () => 2 }
    expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), report, stored, newer)).toBe(true)
    await vi.waitFor(() => expect(stored).toHaveBeenCalledTimes(1))
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('keeps a new rest owed when its report could not be saved', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const first = await startWithFallback(fixture, {})
    const target = {
      kind: 'local' as const,
      dispatch: fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    }
    fixture.db.db.exec(`CREATE TRIGGER refuse_settle BEFORE INSERT ON worker_presence
      WHEN NEW.report IS NULL AND NEW.reported_generation IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'database is locked'); END`)
    observeWorker(
      fixture.db,
      target,
      {
        presence: 'at-rest',
        fence: 'turn:1',
        rest: { from: 'term_worker_1', lastOutput: undefined, ...usageLimit, reason: 'errored' },
        legacyStopKey: 'usage-limit'
      },
      { getDb: () => fixture.db, isWaitingForMail: () => false, notify: () => {} }
    )
    expect(readWorkerPresence(fixture.db, first.dispatchId)?.report).toBeTruthy()
  })
})

describe('worker fallback agents when the agent stops answering', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
    vi.restoreAllMocks()
  })

  function listedWorker(fallbackAgents: string[] = ['claude', 'gemini']) {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    const deps = {
      getDb: () => fixture.db,
      isWaitingForMail: () => false,
      notify: () => {},
      agentFallback: workerAgentFallbackHandOff(fixture.runtime)
    }
    return { fixture, deps, start: () => startWithFallback(fixture, { fallbackAgents }) }
  }

  async function movedTo(
    fixture: ReturnType<typeof createWorkerReleaseFixture>,
    first: { taskId: string; dispatchId: string }
  ) {
    await vi.waitFor(() =>
      expect(
        fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, 'agent-fallback'))
      ).toBeDefined()
    )
    const next = fixture.db.dispatches.getDispatchContext(first.taskId)!
    expect(next.retry_of_dispatch_id).toBe(first.dispatchId)
    return startOptions(fixture.db, next.id)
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
    const end = (dispatchId: string) =>
      observeWorkerEnd(
        fixture.db,
        fixture.runtime.getRuntimeId(),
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

    end(crashed.dispatchId)
    end(rested.dispatchId)

    expect(await movedTo(fixture, crashed)).toMatchObject({
      agent: 'claude',
      agentFallback: { fromDispatchId: crashed.dispatchId, trigger: 'crashed' }
    })
    expect(fixture.db.dispatches.getDispatchContext(rested.taskId)?.id).toBe(rested.dispatchId)
    expect(fixture.db.dispatches.getDispatchContextById(rested.dispatchId)?.status).toBe('failed')
  })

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
