import { expect, it, vi } from 'vitest'
import { activeProviderContext } from '../../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import { HOST_TEST_NOW as NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { HANDLE, RUNTIME, SESSION, startWorker } from './chat-worker-exit-reporting.test-fixture'
import {
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS,
  USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
} from './chat-worker-usage-limit-stall'

it('reports the same interrupted request once and offers in-place resume after the adapter settles it first', async () => {
  const worker = await startWorker()
  const linkedThread = activeProviderContext(worker.record()).head?.handle.nativeId
  worker.endTimeline()
  await worker.sink.written?.()
  await worker.reportExit()
  await worker.reportExit()

  expect(await worker.readReports()).toMatchObject([
    {
      turnOutcome: 'interruption',
      dispatchId: worker.dispatch.id,
      failureKind: 'providerExited',
      detail: 'fixture process exit code 42'
    }
  ])
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    stage: { worker: 'ready', dispatch: 'dispatched', detail: 'input_accepted' },
    attention: { requiresAction: true, categories: ['interruption'] },
    nextAction: {
      kind: 'recover',
      argv: [
        'orchestration',
        'send',
        '--to',
        `dispatch:${worker.dispatch.id}`,
        '--subject',
        'Continue',
        '--body',
        'Continue the interrupted task.'
      ]
    }
  })

  const resumed = await worker.resume()
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.task_id).toBe(worker.task.id)
  expect(activeProviderContext(worker.record()).head?.handle.nativeId).toBe(linkedThread)
  worker.database.completeDispatch(worker.dispatch.id)
  await worker.current.host.handleAdapterEvent({ ...worker.exit, ...resumed })
  expect(await worker.readReports()).toHaveLength(1)
})

it('keeps inspection guidance when an idle provider exits behind a usage-limit mail hold', async () => {
  const worker = await startWorker()
  await worker.finishAtUsageLimit()
  expect(await worker.journal.queuedMessages.failureHolds()).toBe(true)
  await worker.reportExit()
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    nextAction: { argv: ['orchestration', 'worker-read', '--dispatch', worker.dispatch.id] }
  })
})

it('wakes on a proven exit when the journal detail read fails and leaves an explicit stop quiet', async () => {
  const worker = await startWorker({ unavailableErrorRead: true })
  const writeStarted = deferred<void>()
  const releaseWrite = deferred<void>()
  const appendSteps = worker.journal.appendSteps.bind(worker.journal)
  const slowWrite = vi
    .spyOn(worker.journal, 'appendSteps')
    .mockImplementationOnce(async (...args) => {
      writeStarted.resolve(undefined)
      await releaseWrite.promise
      return appendSteps(...args)
    })
  try {
    worker.writePartialReply()
    const written = worker.sink.written?.()
    await writeStarted.promise
    const ended = worker.reportExit()
    releaseWrite.resolve(undefined)
    await Promise.all([written, ended])
  } finally {
    releaseWrite.resolve(undefined)
    slowWrite.mockRestore()
  }

  expect(await worker.readReports()).toMatchObject([
    { turnOutcome: 'interruption', dispatchId: worker.dispatch.id }
  ])
  await worker.resume()
  await worker.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    attention: { requiresAction: false },
    nextAction: { argv: ['orchestration', 'worker-read', '--dispatch', worker.dispatch.id] }
  })
  expect(await worker.readReports()).toHaveLength(1)
})

it('escalates a usage limit once while Orca keeps continuing the worker, and again once it stops', async () => {
  const autoContinue = { enabled: true }
  const worker = await startWorker({ autoContinue })
  const resetsAt = new Date(NOW + 60_000).toISOString()
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toMatchObject([
    { failureKind: 'usageLimitReached', resetsAt, continuesAt: resetsAt, orcaContinues: true }
  ])

  // The continued turn meets the same limit while Orca still continues it: no second escalation.
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('continued')
  expect(await worker.readReports()).toHaveLength(1)

  // Orca no longer continues it: the next limit escalates once more, with the reset.
  autoContinue.enabled = false
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('stopped')
  const reports = await worker.readReports()
  expect(reports).toHaveLength(2)
  expect(reports[1]).toMatchObject({ failureKind: 'usageLimitReached', resetsAt })
  expect(reports[1]).not.toHaveProperty('orcaContinues')
})

// Invariant: a coordinator whose worker Orca promised to continue is woken again within a bounded
// time if the hold never lifts, exactly once per limit, across a restart too.
it('wakes the coordinator once when a usage-limit hold outlasts the continue Orca promised', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  // Orca's continue meets the limit again with a later reset: quiet, and the promise still stands.
  observeChatWorkerWorking(SESSION, worker.deps)
  const later = NOW + 3 * 60 * 60_000
  await worker.finishAtUsageLimit('continued', { resetsAt: later })
  expect(await worker.readReports()).toHaveLength(1)
  // Mail to the held worker waits behind its limit: it is no reason to stay quiet.
  worker.mailWorker('When you resume, also update the changelog.')
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due - 1)
  expect(await worker.readReports()).toHaveLength(1)

  await worker.advanceTo(due)
  const reports = await worker.readReports()
  expect(reports).toHaveLength(2)
  // It names the later continue Orca now has scheduled, read from the turn it is held on now.
  expect(reports[1]).toMatchObject({
    failureKind: 'usageLimitReached',
    continuesAt: new Date(later).toISOString()
  })
  expect(reports[1]).toHaveProperty('stalledSince')
  expect(reports[1]).not.toHaveProperty('orcaContinues')

  // That later continue is the next promise, armed as the reminder went out: if it never comes
  // either, one last reminder, with Orca running throughout.
  await worker.advanceTo(later + USAGE_LIMIT_STALL_MARGIN_MS - 1)
  expect(await worker.readReports()).toHaveLength(2)
  await worker.advanceTo(later + USAGE_LIMIT_STALL_MARGIN_MS)
  const last = await worker.readReports()
  expect(last).toHaveLength(3)
  expect(last[2]).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(last[2]).not.toHaveProperty('continuesAt')

  // A restart sends nothing more.
  worker.restart()
  await worker.advanceTo(later + 2 * 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(3)
  // The mail sent during the hold is new work: meeting the limit on it is news, reminders or not.
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('again')
  const after = await worker.readReports()
  expect(after).toHaveLength(4)
  expect(after[3]).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(after[3]).not.toHaveProperty('stalledSince')
})

it('sends no stall wake when the worker resumes before the deadline, and keeps no timer for it', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  expect(worker.armedStalls()).toBe(1)
  observeChatWorkerWorking(SESSION, worker.deps)
  expect(worker.armedStalls()).toBe(0)
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS + 60 * 60_000)
  worker.restart()
  expect(await worker.readReports()).toHaveLength(1)
})

it.each(['exit', 'close'] as const)(
  'wakes through the existing deadline when the replacement %s report cannot be stored',
  async (event) => {
    const worker = await startWorker({ autoContinue: { enabled: true } })
    await worker.finishAtUsageLimit()
    expect(await worker.readReports()).toHaveLength(1)
    const { notify } = worker.deps
    notify.mockClear()
    vi.spyOn(worker.database, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('transient insert error')
    })
    const closed = { sessionId: SESSION, fence: worker.exit.fence }
    if (event === 'exit') {
      reportChatWorkerProviderDeath({ ...closed, reason: null }, worker.deps)
    } else {
      reportChatWorkerClosedByUser(closed, RUNTIME, worker.deps)
    }
    const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
    expect(await worker.readReports()).toHaveLength(1)
    expect(notify).not.toHaveBeenCalled()
    await worker.advanceTo(due)
    const reports = await worker.readReports()
    expect(reports).toHaveLength(2)
    expect(reports[1]).toHaveProperty('stalledSince')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(worker.armedStalls()).toBe(0)
  }
)

it('re-arms a stall deadline the restart found still pending, and wakes once when it passes', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  // The app went down before the deadline; the restarted app arms it from its records.
  worker.restart()
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing the reminder when storing it fails, and sends it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.insertMessage.bind(worker.database)
  let failures = 1
  worker.database.insertMessage = (message) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database or disk is full')
    }
    return insert(message)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due)
  expect(await worker.readReports()).toHaveLength(1)
  await worker.advanceTo(due + 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing the reminder when reading its records fails as it comes due', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const read = worker.database.getMessageById.bind(worker.database)
  let failures = 1
  worker.database.getMessageById = (id) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database is locked')
    }
    return read(id)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due)
  expect(await worker.readReports()).toHaveLength(1)
  await worker.advanceTo(due + 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing a reminder whose records could not be read when it was armed', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const read = worker.database.getMessageById.bind(worker.database)
  let failures = 1
  worker.database.getMessageById = (id) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database is locked')
    }
    return read(id)
  }
  worker.restart()
  await worker.advanceTo(NOW + 60 * 60_000)
  await worker.advanceTo(NOW + 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing reminders when a restart could not list the held workers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  worker.restart({ listed: false })
  await worker.advanceTo(NOW + 60 * 60_000)
  await worker.advanceTo(NOW + 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps one hourly probe for a reminder whose saves gave up, and delivers it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.insertMessage.bind(worker.database)
  let full = true
  worker.database.insertMessage = (message) => {
    if (full) {
      throw new Error('database or disk is full')
    }
    return insert(message)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  const minute = 60_000
  // The first try and six retries, backing off: then only the shared probe is left.
  for (const offset of [0, 1, 3, 7, 15, 31, 63]) {
    await worker.advanceTo(due + offset * minute)
  }
  expect(worker.armedStalls()).toBe(0)
  expect(worker.pendingTimers()).toBe(1)
  // A probe that fails again rejoins the set: still one timer, no new retry series.
  await worker.advanceTo(due + 123 * minute)
  await worker.advanceTo(due + 123 * minute)
  expect(worker.pendingTimers()).toBe(1)
  expect(await worker.readReports()).toHaveLength(1)
  full = false
  await worker.advanceTo(due + 183 * minute)
  await worker.advanceTo(due + 183 * minute)
  expect(await worker.readReports()).toHaveLength(2)
  expect(worker.pendingTimers()).toBe(0)
})

it('holds a deadline that passed while Orca was down until its continue sweep had its chance', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  worker.quit()
  const back = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS + 60 * 60_000
  await worker.advanceTo(back)
  worker.restart()
  // Orca still has this continue due: the reminder waits for the sweep, then a bounded while more.
  for (let at = back; at < back + USAGE_LIMIT_STALL_STARTUP_DEFER_MS; at += 30_000) {
    await worker.advanceTo(at)
  }
  expect(await worker.readReports()).toHaveLength(1)
  for (
    let at = back + USAGE_LIMIT_STALL_STARTUP_DEFER_MS;
    at <= back + 2 * USAGE_LIMIT_STALL_STARTUP_DEFER_MS;
    at += 30_000
  ) {
    await worker.advanceTo(at)
  }
  expect(await worker.readReports()).toHaveLength(2)
})

it('owes no stall wake for a usage limit with no reset time: its one escalation already says to act', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit('work', {})
  const [first] = await worker.readReports()
  expect(first).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(first).not.toHaveProperty('orcaContinues')
  worker.restart()
  await worker.advanceTo(NOW + 2 * USAGE_LIMIT_UNKNOWN_RESET_STALL_MS)
  expect(await worker.readReports()).toHaveLength(1)
})

it('fails the Dispatch and tells the coordinator once when a person closes a running chat worker', async () => {
  const worker = await startWorker()
  await worker.current.host.close(SESSION, 'user-close')
  await worker.current.host.close(SESSION, 'user-close')

  expect(await worker.readReports()).toMatchObject([
    { dispatchId: worker.dispatch.id, handle: HANDLE, stopReason: 'lost' }
  ])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('failed')
  expect(worker.database.getWorkerDispatch(worker.dispatch.id)?.state).toBe('failed')
})

/** The provider outlives this stop, which keeps its cause on the still-live child. */
async function leaveStopUnproven(
  worker: Awaited<ReturnType<typeof startWorker>>,
  stop: () => Promise<void>
) {
  worker.current.closeSession.mockResolvedValueOnce(false)
  await expect(stop()).rejects.toThrow()
  expect(worker.current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeTruthy()
}

it.each([
  [
    'an Orca eviction',
    (worker: Awaited<ReturnType<typeof startWorker>>) => worker.current.host.close(SESSION, 'evict')
  ],
  [
    'an Orca eviction that joins a workspace sleep stop',
    async (worker: Awaited<ReturnType<typeof startWorker>>) => {
      // Sleep's stop is left unproven, so the eviction joins its 'user-close' on the live provider.
      await leaveStopUnproven(worker, () =>
        worker.lifetime.stopAgent(SESSION, { cause: 'user-close' })
      )
      await worker.current.host.close(SESSION, 'evict')
    }
  ],
  [
    "a person's close that joins an unproven Stop",
    async (worker: Awaited<ReturnType<typeof startWorker>>) => {
      await leaveStopUnproven(worker, () =>
        worker.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
      )
      await worker.current.host.close(SESSION, 'user-close')
    }
  ],
  [
    "a person's close after workspace sleep already stopped the provider",
    async (worker: Awaited<ReturnType<typeof startWorker>>) => {
      await worker.lifetime.stopAgent(SESSION, { cause: 'user-close' })
      await worker.current.host.close(SESSION, 'user-close')
    }
  ],
  [
    'quitting Orca',
    (worker: Awaited<ReturnType<typeof startWorker>>) =>
      worker.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  ]
])('sends no closed-worker message for %s', async (_, end) => {
  const worker = await startWorker()
  await end(worker)
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('dispatched')
})

it('sends nothing when a person closes a chat worker that already reported worker_done', async () => {
  const worker = await startWorker()
  worker.database.completeDispatch(worker.dispatch.id)
  await worker.current.host.close(SESSION, 'user-close')
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('completed')
})

it('leaves an in-flight worker-stop to settle its own stop when a person closes the chat', async () => {
  const worker = await startWorker()
  worker.database.beginWorkerStop(worker.dispatch.id, RUNTIME)
  await worker.current.host.close(SESSION, 'user-close')
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.getWorkerDispatch(worker.dispatch.id)?.state).toBe('stopping')
})
