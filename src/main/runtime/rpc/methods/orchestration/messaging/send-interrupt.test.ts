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
import { eraseRpcMethods } from '../../../core'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'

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

function lastDispatchedText(rig: QueuedMessageTestRig): string {
  return JSON.stringify(rig.dispatch.mock.calls.at(-1)?.[0]?.body ?? '')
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
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation((handle) => {
    delivery.deliverForHandle(handle)
  })
  // Mirror terminal-pane-mail-routing's idle-edge wake on status transition.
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

    const task = db.createTask({ spec: 'long chat task' })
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
    const cancelSpy = vi.spyOn(rig.host, 'cancel')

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
    // Never invokes chat Stop (host.cancel), never closes or restarts the provider process, never pauses queued prompts.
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

    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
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

  it('delivers when the turn finishes if the provider refuses interruptTurn and never holds the mailbox', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const refusal = Promise.withResolvers<{ cancelled: boolean }>()
    rig.interruptTurn.mockImplementationOnce(() => refusal.promise)
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()

    const task = db.createTask({ spec: 'unstoppable turn' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)
    const { unsub } = wireStructuredDelivery(db, runtime, rig, `dispatch:${dispatch.id}`)
    cleanups.push(unsub)

    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    const dispatchedBefore = rig.dispatch.mock.calls.length
    const receipt = await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'After refused interrupt',
        body: 'Still must arrive.',
        interrupt: true
      },
      ctx
    )
    expect(receipt).toMatchObject({
      message: { id: expect.any(String) },
      interrupt: 'stop requested'
    })
    await eventually(() => expect(rig!.interruptTurn).toHaveBeenCalledTimes(1))
    expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toMatchObject([
      { subject: 'After refused interrupt', body: 'Still must arrive.' }
    ])

    // Remove the idle-edge subscriber before the turn finishes so delivery depends on the refusal nudge itself.
    unsub()
    await providerTurn(rig, working, 'completed')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).not.toBe('working')
    )
    expect(rig.dispatch.mock.calls.length).toBe(dispatchedBefore)

    refusal.resolve({ cancelled: false })

    await eventually(() => {
      expect(rig!.dispatch.mock.calls.length).toBeGreaterThan(dispatchedBefore)
      const nextText = lastDispatchedText(rig!)
      expect(nextText).toContain('After refused interrupt')
      expect(nextText).toContain('Still must arrive.')
    })
  })

  it('sends normal mail without interrupting an idle chat worker', async () => {
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()

    const chatTask = db.createTask({ spec: 'idle chat task' })
    const chatDispatch = createRootDispatch(db, chatTask.id, CHAT_ASSIGNEE)
    const { unsub } = wireStructuredDelivery(db, runtime, rig, `dispatch:${chatDispatch.id}`)
    cleanups.push(unsub)

    const receipt = await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${chatDispatch.id}`,
        subject: 'Follow up',
        body: 'Please check this.',
        interrupt: true
      },
      ctx
    )

    expect(receipt).toMatchObject({
      interrupt: 'not available for this agent (delivered as normal mail)'
    })
    await eventually(() => {
      expect(lastDispatchedText(rig!)).toContain('Follow up')
    })
    expect(rig.interruptTurn).not.toHaveBeenCalled()
    expect(rig.cancelTurn).not.toHaveBeenCalled()
  })

  it('does not cold-open an unopened chat worker', async () => {
    rig = await createQueuedMessageTestRig()
    await rig.host.close(HOST_TEST_SESSION, 'evict')
    expect(rig.host.hasSession(HOST_TEST_SESSION)).toBe(false)
    setStructuredAgentSessionHost(rig.host)

    const { db, runtime, ctx } = harness.setup()
    const notifySpy = vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const attachSpy = vi.spyOn(rig.host, 'attach')

    const task = db.createTask({ spec: 'unopened chat task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    const startsBefore = rig.starts.mock.calls.length
    await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Wake unopened',
        body: 'Normal mail resumes it.',
        interrupt: true
      },
      ctx
    )

    expect(rig.interruptTurn).not.toHaveBeenCalled()
    expect(attachSpy).not.toHaveBeenCalled()
    expect(rig.starts.mock.calls.length).toBe(startsBefore)
    expect(notifySpy).toHaveBeenCalledWith(`dispatch:${dispatch.id}`, 'status')
  })

  it('saves and delivers ordinary mail to a working chat without a provider Stop', async () => {
    rig = await createQueuedMessageTestRig({ supportsTurnInterrupt: false })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    const task = db.createTask({ spec: 'unsupported provider task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)
    const mailbox = `dispatch:${dispatch.id}`
    const { unsub } = wireStructuredDelivery(db, runtime, rig, mailbox)
    cleanups.push(unsub)

    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    const receipt = await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: mailbox,
        subject: 'Pivot',
        body: 'Still must arrive.',
        interrupt: true
      },
      ctx
    )
    expect(receipt).toMatchObject({
      message: { id: expect.any(String) },
      interrupt: 'not available for this agent (delivered as normal mail)'
    })
    expect(db.getAllMessagesForHandle(mailbox)).toMatchObject([
      { subject: 'Pivot', body: 'Still must arrive.' }
    ])
    expect(rig.interruptTurn).not.toHaveBeenCalled()
    await providerTurn(rig, working, 'completed')
    await eventually(() => expect(lastDispatchedText(rig!)).toContain('Still must arrive.'))
  })

  it('bounds concurrent --interrupt sends on one active turn to a single interruptTurn call', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    const task = db.createTask({ spec: 'burst interrupt task' })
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

  it('uses published activeTurn.turnId so a successive turn is not suppressed while an earlier interrupt is pending', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    const task = db.createTask({ spec: 'successive turns task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    let activeTurn = 'turn-A'
    vi.spyOn(rig.host, 'publishedWork').mockImplementation(
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only activeTurn.turnId read by interruptWorkerTurnAndNudge.
        ({ activeTurn: { turnId: activeTurn } }) as ReturnType<
          QueuedMessageTestRig['host']['publishedWork']
        >
    )
    const firstInterrupt = Promise.withResolvers<{ cancelled: boolean; turnId?: string }>()
    rig.interruptTurn
      .mockImplementationOnce(() => firstInterrupt.promise)
      .mockImplementationOnce(async ({ turnId }) => ({ cancelled: true, turnId }))

    const firstSend = harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Interrupt A',
        body: 'Stop A',
        interrupt: true
      },
      ctx
    )
    await eventually(() =>
      expect(rig!.interruptTurn).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'turn-A' }))
    )

    // Turn B begins before Turn A's interrupt promise resolves; Turn B must not be deduplicated against Turn A.
    activeTurn = 'turn-B'
    await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Interrupt B',
        body: 'Stop B',
        interrupt: true
      },
      ctx
    )
    await eventually(() =>
      expect(rig!.interruptTurn).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'turn-B' }))
    )
    expect(rig.interruptTurn).toHaveBeenCalledTimes(2)
    // Late Turn A resolution must not overwrite Turn B's acknowledgement.
    firstInterrupt.resolve({ cancelled: true, turnId: 'turn-A' })
    await firstSend
    await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Interrupt B duplicate',
        body: 'Should stay deduplicated',
        interrupt: true
      },
      ctx
    )
    expect(rig.interruptTurn).toHaveBeenCalledTimes(2)
  })

  it('stops a successor turn published while an interrupt sent before any turn id was pending', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    const nudges = vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    const task = db.createTask({ spec: 'unpublished turn task' })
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

  it('delivers a child worker status sent with --interrupt to its creator Dispatch and stops the turn', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    const parent = createRootDispatch(db, db.createTask({ spec: 'parent' }).id, CHAT_ASSIGNEE)
    const child = createRootDispatch(db, db.createTask({ spec: 'child' }).id, 'term_child')
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
      .run(parent.id, child.id)
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    const mailbox = `dispatch:${parent.id}`
    const status = { from: 'term_child', to: mailbox, subject: 'Wrong branch', body: 'Stop.' }
    await expect(harness.call('orchestration.send', status, ctx)).resolves.toMatchObject({
      recorded: { dispatchId: child.id },
      recipients: 0
    })
    expect(db.getAllMessagesForHandle(mailbox)).toEqual([])
    expect(rig.interruptTurn).not.toHaveBeenCalled()

    await expect(
      harness.call('orchestration.send', { ...status, interrupt: true }, ctx)
    ).resolves.toMatchObject({
      message: { id: expect.any(String) },
      interrupt: 'stop requested'
    })
    expect(db.getAllMessagesForHandle(mailbox)).toMatchObject([{ subject: 'Wrong branch' }])
    await eventually(() => expect(rig!.interruptTurn).toHaveBeenCalledTimes(1))

    // A finished creator has no turn to stop: the status is still kept, as a note.
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(parent.id)
    await expect(
      harness.call('orchestration.send', { ...status, interrupt: true }, ctx)
    ).resolves.toMatchObject({ recorded: { dispatchId: child.id }, recipients: 0 })
  })

  it('rejects --interrupt when --to is omitted or targets a run or bot', () => {
    const sendMethod = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
    expect(() =>
      sendMethod.params!.parse({ subject: 'Update', body: 'Status', interrupt: true })
    ).toThrow('--interrupt requires --to dispatch:<id>.')
    expect(() =>
      sendMethod.params!.parse({
        to: 'run:run_1',
        subject: 'Update',
        body: 'Status',
        interrupt: true
      })
    ).toThrow('--interrupt requires --to dispatch:<id>.')
    expect(() =>
      sendMethod.params!.parse({
        to: 'bot:helper',
        subject: 'Update',
        body: 'Status',
        interrupt: true
      })
    ).toThrow('--interrupt requires --to dispatch:<id>.')
  })
})
