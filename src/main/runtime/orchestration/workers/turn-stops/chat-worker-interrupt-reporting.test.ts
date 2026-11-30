import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { activeProviderContext } from '../../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { MessageWake } from '../../mailbox/runtime-message-waiters'
import { mintStructuredWorkerPaneKey } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { resolveStructuredWorkerIdentity } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import {
  CHAT_WORKER_EXIT_HANDLE as HANDLE,
  CHAT_WORKER_EXIT_SESSION as SESSION,
  createChatWorkerExitHarness
} from './chat-worker-exit-reporting.test-fixture'

const { harness, startWorker, cleanup } = createChatWorkerExitHarness()
afterEach(cleanup)

it('interrupts a working chat through Dispatch mail and accepts its report from the resumed chat', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  onTestFinished(() => clock.mockRestore())
  const worker = await startWorker()
  const { ctx, runtime, dispatch, task, database, current } = worker
  const identity = resolveStructuredWorkerIdentity(HANDLE, database)
  if (!identity) {
    throw new Error('expected a worker identity')
  }
  vi.mocked(runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
    handle === HANDLE ? identity.processIncarnation : null
  )
  const to = `dispatch:${dispatch.id}`
  const thread = activeProviderContext(worker.record()).head?.handle.nativeId
  const fence = worker.record().lease.runtimeFence
  current.cancelTurn.mockImplementationOnce(async () => {
    worker.endTimeline()
    await worker.sink.written?.()
    return { cancelled: true }
  })
  const interruptedTurn = (await current.host.currentWork(SESSION))?.activeTurnId()
  expect(interruptedTurn).toEqual(expect.any(String))
  const observer = runtime.waitForMessage(to, { peek: true, timeoutMs: 10_000 })
  const result = await harness.call(
    'orchestration.send',
    { from: 'term_coordinator', to, interrupt: true, subject: 'Continue the dispatched task' },
    ctx
  )
  expect(result).toMatchObject({ interrupt: { state: 'interrupted' } })
  expect(await observer).toBeInstanceOf(MessageWake)
  expect(database.getWorkerDispatch(dispatch.id)?.state).toBe('ready')
  expect(database.getDispatchContextById(dispatch.id)?.process_incarnation).toBe(
    identity.processIncarnation
  )
  expect((await current.host.currentWork(SESSION))?.activeTurnId()).not.toBe(interruptedTurn)
  // The ordinary delivery lane starts another turn in the same conversation.
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
  expect(current.dispatch.mock.calls[0]?.[0].body.blocks).toEqual([
    expect.objectContaining({
      type: 'text',
      text: expect.stringContaining('Continue the dispatched task')
    })
  ])
  expect(activeProviderContext(worker.record()).head?.handle.nativeId).toBe(thread)
  expect(worker.record().lease.runtimeFence).toBe(fence)
  expect(await worker.readReports()).toEqual([])

  const report = await harness.call(
    'orchestration.send',
    {
      from: HANDLE,
      subject: 'Finished the same task',
      body: 'Completed the work.',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    },
    {
      runtime,
      orchestrationCaller: {
        address: HANDLE,
        terminalHandle: HANDLE,
        paneKey: identity.paneKey,
        orcaSessionId: SESSION,
        sessionId: SESSION,
        workspaceId: HOST_TEST_LOCATION.workspaceId
      }
    }
  )
  expect(report).toMatchObject({ lifecycle: { action: 'completed' } })
  expect(database.getTask(task.id)?.status).toBe('completed')
})

it.each(['settled', 'fallback', 'error', 'refused', 'guard-error'] as const)(
  'releases the resolved Run mailbox when a worker interrupt is %s',
  async (outcome) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    onTestFinished(() => clock.mockRestore())
    const worker = await startWorker()
    const { current, dispatch, database, ctx, runtime } = worker
    const fence = worker.record().lease.runtimeFence
    const nestedRun = database.createRun({
      objective: 'coordinate a helper',
      coordinatorHandle: HANDLE,
      coordinatorPaneKey: mintStructuredWorkerPaneKey(SESSION),
      coordinatorOrcaSessionId: SESSION
    })
    const mailbox = `run:${nestedRun.id}`
    const to = `dispatch:${dispatch.id}`
    const queued = await current.send('Update the changelog', 'queue-if-active').result
    expect(queued).toMatchObject({ ok: true, value: { queued: { messageId: expect.any(String) } } })
    const entered = deferred<void>()
    const release = deferred<void>()
    current.cancelTurn.mockImplementationOnce(async ({ resolveLiveTurnId }) => {
      entered.resolve()
      await release.promise
      if (outcome === 'refused') {
        return { cancelled: false, refusal: { unsupported: true } }
      }
      if (outcome === 'guard-error') {
        const read = vi
          .spyOn(worker.journal.reads, 'work')
          .mockRejectedValueOnce(new Error('The turn read was interrupted'))
        try {
          await resolveLiveTurnId?.()
        } finally {
          read.mockRestore()
        }
        throw new Error('Expected an unreadable turn to refuse cancellation')
      }
      if (outcome === 'settled') {
        worker.endTimeline()
        await worker.sink.written?.()
      } else {
        clock.mockReturnValue(NOW + 5_000)
      }
      return { cancelled: true }
    })
    if (outcome === 'error') {
      current.closeSession.mockResolvedValueOnce(false)
    }

    const sent = harness.call(
      'orchestration.send',
      { from: 'term_coordinator', to, interrupt: true, subject: 'Continue the task' },
      ctx
    )
    await Promise.race([
      entered.promise,
      sent.then(() => {
        throw new Error('the send settled before cancelling the working turn')
      })
    ])
    const read = () =>
      database.takeRunDelivery({
        runId: nestedRun.id,
        consumerGeneration: nestedRun.consumer_generation,
        taker: { kind: 'orca' }
      })
    const woken = runtime.waitForMessage(mailbox, { timeoutMs: 10_000 })
    let earlyDelivery
    try {
      earlyDelivery = read()
    } finally {
      release.resolve()
    }

    const result = await sent
    expect(earlyDelivery).toBeUndefined()
    expect(await woken).toBeInstanceOf(MessageWake)
    expect(read()?.messages.map(({ subject }) => subject)).toEqual(['Continue the task'])
    expect(read()).toBeUndefined()
    const interrupted = outcome === 'settled' || outcome === 'fallback'
    expect(result).toMatchObject({
      interrupt: { state: interrupted ? 'interrupted' : 'unconfirmed' }
    })
    if (!interrupted) {
      const turnId = (await current.host.currentWork(SESSION))?.activeTurnId()
      expect(turnId).toEqual(expect.any(String))
      expect(await worker.journal.stopMarks.personStopDecides(turnId ?? null)).toBe(false)
      expect(result).toMatchObject({
        interrupt: { message: expect.stringContaining('orca orchestration worker-show') }
      })
      expect(worker.record().lease.runtimeFence).toBe(fence)
    }
    if (outcome === 'fallback') {
      expect(result).toMatchObject({
        interrupt: { message: expect.stringContaining('within 5 seconds') }
      })
    }
    if (interrupted) {
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
      expect(current.dispatch.mock.calls[0]?.[0].body.blocks).toEqual([
        { type: 'text', text: 'Update the changelog' }
      ])
      if (outcome === 'fallback') {
        expect(worker.record().lease.runtimeFence).toBeGreaterThan(1)
      }
    }
  }
)
