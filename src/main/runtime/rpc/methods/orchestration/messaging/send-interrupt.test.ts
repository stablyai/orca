import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const CHAT_ASSIGNEE = `orca_session_id:${HOST_TEST_SESSION}`

async function providerTurn(
  rig: QueuedMessageTestRig,
  id: string,
  state: 'running' | 'completed' | 'interrupted'
) {
  const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
  const fence = rig.host.deps.store.getConversation(HOST_TEST_SESSION)?.currentFence ?? 1
  await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

function wireStructuredDelivery(
  db: ReturnType<ReturnType<typeof createOrchestrationRpcHarness>['setup']>['db'],
  runtime: ReturnType<ReturnType<typeof createOrchestrationRpcHarness>['setup']>['runtime'],
  rig: QueuedMessageTestRig,
  mailboxHandle: string
) {
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) => {
      const custody = structuredMailboxCustody(handle, db)
      return typeof custody === 'object' ? custody : null
    },
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: null, agent: null }),
    host: createStructuredMailboxPointerHost()
  })
  vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation((handle) => {
    delivery.deliverForHandle(handle)
  })
  // Mirror StructuredSessionMail's idle-edge wake on status transition.
  const unsub = rig.host.subscribeStatus({
    id: 'test-mail-wake',
    emit: (event) => {
      if (
        event.type === 'status' &&
        event.session.sessionId === HOST_TEST_SESSION &&
        event.session.status !== 'working'
      ) {
        delivery.deliverForHandle(mailboxHandle)
      }
    }
  })
  return { delivery, unsub }
}

describe('orchestration.send --interrupt (chat workers)', () => {
  const harness = createOrchestrationRpcHarness()
  let rig: QueuedMessageTestRig | null = null
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
    setStructuredAgentSessionHost(null)
    if (rig) {
      await rig.dispose()
      rig = null
    }
    harness.cleanup()
    vi.restoreAllMocks()
  })

  it('interrupts only the turn, keeps queued user prompts and provider process intact, delivers mail next, and keeps worker_done working', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()

    const task = db.tasks.createTask({ spec: 'long chat task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)
    const { unsub } = wireStructuredDelivery(db, runtime, rig, `dispatch:${dispatch.id}`)
    cleanups.push(unsub)

    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    // Queue a user prompt while the turn is running; turn-only interrupt must not withdraw or pause it.
    await rig.send('Queued user follow-up', 'queue-if-active')
    await eventually(async () => {
      const drafts = await rig!.drafts()
      expect(drafts).toHaveLength(1)
      expect(drafts[0]).toMatchObject({ state: 'waiting' })
      expect(drafts[0]?.paused).toBeFalsy()
    })

    const startsBefore = rig.starts.mock.calls.length
    const cancelSpy = vi.spyOn(rig.host.mutations, 'cancel')

    const receipt = await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Change course',
        body: 'Do the new plan instead.',
        interrupt: true
      },
      ctx
    )

    expect(receipt).toMatchObject({ interrupt: 'stop requested' })

    await eventually(() =>
      expect(rig!.interruptTurn).toHaveBeenCalledWith({
        sessionId: HOST_TEST_SESSION,
        turnId: `turn-of-${working}`,
        fence: 1
      })
    )
    // Never invokes chat Stop (host.mutations.cancel), never closes or restarts the provider process, never pauses queued prompts.
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(rig.cancelTurn).not.toHaveBeenCalled()
    expect(rig.closeSession).not.toHaveBeenCalled()
    expect(rig.starts.mock.calls.length).toBe(startsBefore)
    expect(await rig.queuePause()).toBeNull()
    const draftsAfter = await rig.drafts()
    expect(draftsAfter).toHaveLength(1)
    expect(draftsAfter[0]).toMatchObject({ state: 'waiting' })
    expect(draftsAfter[0]?.paused).toBeFalsy()

    // Ending the interrupted turn drains the still-queued user prompt without restarting the process.
    await providerTurn(rig, working, 'interrupted')

    let queuedId: string | undefined
    await eventually(() => {
      const queuedCall = rig!.dispatch.mock.calls.find((call) =>
        JSON.stringify(call[0]?.body ?? '').includes('Queued user follow-up')
      )
      expect(queuedCall).toBeDefined()
      queuedId = queuedCall?.[0]?.clientMessageId
    })
    await rig.settleAccepted(queuedId!, 'working')
    await providerTurn(rig, queuedId!, 'completed')

    await eventually(() => {
      const dispatched = rig!.dispatch.mock.calls.map((call) => JSON.stringify(call[0]?.body ?? ''))
      expect(dispatched.some((text) => text.includes('Change course'))).toBe(true)
      expect(dispatched.some((text) => text.includes('Do the new plan instead.'))).toBe(true)
    })
    expect(rig.closeSession).not.toHaveBeenCalled()
    expect(rig.starts.mock.calls.length).toBe(startsBefore)

    expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    const chatSessionId = parseOrcaSessionAddress(CHAT_ASSIGNEE)!
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: CHAT_ASSIGNEE,
          subject: 'Finished',
          body: 'Completed the new plan.',
          type: 'worker_done',
          payload: JSON.stringify({
            taskId: task.id,
            dispatchId: dispatch.id,
            outcome: 'succeeded'
          })
        },
        {
          ...ctx,
          orchestrationCaller: {
            address: CHAT_ASSIGNEE,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: chatSessionId,
            sessionId: chatSessionId,
            workspaceId: 'ws-1'
          }
        }
      )
    ).resolves.toMatchObject({ lifecycle: { action: 'completed' } })
  })

  it('bounds concurrent --interrupt sends on one active turn to a single interruptTurn call', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})

    const task = db.tasks.createTask({ spec: 'burst interrupt task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    let releaseInterrupt: (() => void) | undefined
    rig.interruptTurn.mockImplementation(
      ({ turnId }) =>
        new Promise((resolve) => {
          releaseInterrupt = () => resolve({ cancelled: true, turnId })
        })
    )

    const sends = Array.from({ length: 12 }, (_, index) =>
      harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: `Burst ${index}`,
          body: `Message ${index}`,
          interrupt: true
        },
        ctx
      )
    )

    await eventually(() => expect(rig!.interruptTurn).toHaveBeenCalledTimes(1))
    releaseInterrupt?.()
    await Promise.all(sends)

    // Sequential --interrupt sends to the same unchanged turn after acknowledgment must not repeat interruptTurn
    // and must keep per-interrupt session checks O(1) without scanning unrelated sessions.
    const hasSessionSpy = vi.spyOn(rig.host, 'hasSession')
    rig.interruptTurn.mockImplementation(async ({ turnId }) => ({ cancelled: true, turnId }))
    for (let index = 0; index < 10; index += 1) {
      await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: `Sequential ${index}`,
          body: `Message ${index}`,
          interrupt: true
        },
        ctx
      )
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    expect(rig.interruptTurn).toHaveBeenCalledTimes(1)
    expect(hasSessionSpy).toHaveBeenCalledTimes(10)
  })

  it('stops a successor turn published while an interrupt sent before any turn id was pending', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    const nudges = vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})

    const task = db.tasks.createTask({ spec: 'unpublished turn task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )
    const firstTurn = `turn-of-${working}`

    let published: string | undefined
    vi.spyOn(rig.host, 'publishedWork').mockImplementation(
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only activeTurn.turnId read by interruptWorkerTurnAndNudge.
        ({ activeTurn: published ? { turnId: published } : null }) as ReturnType<
          QueuedMessageTestRig['host']['publishedWork']
        >
    )
    const send = (subject: string) =>
      harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject,
          body: subject,
          interrupt: true
        },
        ctx
      )
    const interrupted = () => rig!.interruptTurn.mock.calls.map(([request]) => request.turnId)

    // The pending stop turns out to own the turn that was then published: one stop is enough.
    const sameTurn = Promise.withResolvers<{ cancelled: boolean; turnId?: string }>()
    rig.interruptTurn.mockImplementationOnce(() => sameTurn.promise)
    await send('Before the turn id')
    await eventually(() => expect(interrupted()).toEqual([firstTurn]))
    published = firstTurn
    await expect(send('Same turn')).resolves.toMatchObject({ interrupt: 'stop requested' })
    sameTurn.resolve({ cancelled: true, turnId: firstTurn })
    await eventually(async () =>
      expect(await send('Same turn again')).toMatchObject({ interrupt: 'stopped current turn' })
    )
    expect(interrupted()).toEqual([firstTurn])

    // Refused stop, newer turn: the newer turn is stopped before any mail can steer into it.
    published = 'turn-B'
    await send('Settle turn B')
    await eventually(() => expect(interrupted()).toEqual([firstTurn, 'turn-B']))
    published = undefined
    const refused = Promise.withResolvers<{ cancelled: boolean }>()
    const successor = Promise.withResolvers<{ cancelled: boolean; turnId?: string }>()
    rig.interruptTurn
      .mockImplementationOnce(() => refused.promise)
      .mockImplementationOnce(() => successor.promise)
    nudges.mockClear()
    await send('Unpublished again')
    await eventually(() => expect(rig!.interruptTurn).toHaveBeenCalledTimes(3))
    published = 'turn-C'
    await Promise.all([send('Stop C'), send('Stop C too')])
    refused.resolve({ cancelled: false })
    await eventually(() =>
      expect(interrupted()).toEqual([firstTurn, 'turn-B', firstTurn, 'turn-C'])
    )
    expect(nudges).not.toHaveBeenCalled()
    await send('Stop C, already pending')
    expect(rig.interruptTurn).toHaveBeenCalledTimes(4)

    // A refused successor stop still leaves every message delivered as normal mail.
    successor.resolve({ cancelled: false })
    await eventually(() => expect(nudges).toHaveBeenCalled())
    expect(rig.interruptTurn).toHaveBeenCalledTimes(4)
  })
})
