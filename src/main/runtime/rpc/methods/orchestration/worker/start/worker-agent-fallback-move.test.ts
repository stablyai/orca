import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStop
} from '../../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import {
  planWorkerAgentFallback,
  workerAgentFallbackHandOff,
  WorkerAgentFallbackHandoffs
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { moveWorkerToFallbackAgent } from './worker-agent-fallback-move'
import { stopWorkerAndHelpers } from '../worker-stop'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { reportWorkerModelWait } from '../../../../../orchestration/workers/turn-stops/worker-model-wait-report'
import { observeWorker } from '../../../../../orchestration/workers/turn-stops/worker-presence-report'
import { reportNeverReadyWorkerStart } from '../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { observeWorkerEnd } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'

const usageLimit: Pick<WorkerTurnStop, 'reason' | 'requestError'> = {
  reason: 'errored',
  requestError: { text: 'Codex hit its usage limit.', kind: 'usageLimitReached', facts: {} }
}

function workerHandles(fixture: ReturnType<typeof createWorkerReleaseFixture>) {
  const { runtime } = fixture
  let seq = 0
  vi.mocked(runtime.parts.launches.createTerminal).mockImplementation(async () => {
    seq += 1
    return { handle: `term_worker_${seq}`, worktreeId: 'repo::worktree', title: 'worker' }
  })
  const pane = (handle: string) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `tab_worker_${match[1]}:bbbbbbbb-bbbb-4bbb-8bbb-${match[1].padStart(12, '0')}`
      : null
  }
  const incarnation = (handle: string) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `pty-worker-${match[1]}:11111111-1111-4111-8111-${match[1].padStart(12, '0')}`
      : null
  }
  vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_coord' ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : pane(handle)
  )
  vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation(incarnation)
  vi.mocked(runtime.parts.orchestration.getOrchestrationDispatchAuthority).mockImplementation(
    (handle) => {
      const paneKey = pane(handle)
      const processIncarnation = incarnation(handle)
      return paneKey && processIncarnation
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these authority fields.
          ({
            terminalHandle: handle,
            paneKey,
            processIncarnation,
            hostScope: { kind: 'local', hostId: 'local' }
          } as never)
        : null
    }
  )
}

async function startWithFallback(
  fixture: ReturnType<typeof createWorkerReleaseFixture>,
  extra: Record<string, unknown>
) {
  const task = fixture.db.tasks.createTask({ spec: 'fallback task', runId: fixture.activeRunId })
  const started: unknown = await fixture.call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    agent: 'codex',
    ...extra
  })
  if (!isStartReceipt(started)) {
    throw new Error(`expected a start receipt, got ${JSON.stringify(started)}`)
  }
  return { taskId: task.id, dispatchId: started.dispatchId }
}

function limitedStop(): WorkerTurnStop {
  return { from: 'term_worker_1', lastOutput: undefined, ...usageLimit }
}

function startOptions(db: OrchestrationDb, dispatchId: string): Record<string, unknown> {
  return JSON.parse(db.workerDispatches.getWorkerDispatch(dispatchId)?.start_options ?? '{}')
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

  it('starts a flagless worker on the shared list, and never reapplies it on a move', async () => {
    const fixture = createWorkerReleaseFixture()
    db = fixture.db
    workerHandles(fixture)
    vi.spyOn(fixture.runtime.parts.workers, 'getSharedFallbackAgents').mockReturnValue([
      { agent: 'codex' },
      { agent: 'claude' },
      { agent: 'gemini' }
    ])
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
    fixture.runtime.resolveOrchestrationAgentLauncher = (selector: string) =>
      selector === 'mycodex' ? 'codex' : undefined
    const first = await startWithFallback(fixture, { fallbackAgents: ['mycodex', 'claude'] })
    expect(startOptions(fixture.db, first.dispatchId)).toMatchObject({
      agent: 'codex',
      fallbackAgents: ['claude']
    })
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
      expect(handoffs.handOff(fixture.db, dispatch, limitedStop(), () => true)).toBe(true)
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      handoffs.releaseOwedMail()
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
