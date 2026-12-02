import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { selectUnfilteredMailboxMessageIds } from '../../../../orchestration/db/messages/role-mailbox-filtered-selection'
import { allowTerminalMailAfterIdle } from '../../../../orchestration/db/messages/terminal-mail-steering'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { eraseRpcMethods } from '../../../core'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'
import { SendParams } from './send-params'
import { replayAcceptedSend } from './send-replay'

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

describe('orchestration.send --interrupt', () => {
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

    await harness.call(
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
    expect(receipt).toMatchObject({ message: { id: expect.any(String) } })
    await eventually(() => expect(rig!.interruptTurn).toHaveBeenCalledTimes(1))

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

    await harness.call(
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

  it('keeps interrupt mail queued across restart while ordinary mail is still readable', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'orca-terminal-interrupt-'))
    cleanups.push(async () => {
      harness.cleanup()
      await rm(folder, { recursive: true, force: true })
    })
    const { db, ctx } = harness.setup(true, null, join(folder, 'orchestration.db'))
    const task = db.createTask({ spec: 'terminal worker task' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker_1')
    const mailboxHandle = `dispatch:${dispatch.id}`

    await harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: mailboxHandle,
        subject: 'Pivot',
        body: 'Use the other approach.',
        interrupt: true
      },
      ctx
    )

    expect(db.getAllMessagesForHandle(mailboxHandle)).toMatchObject([
      { body: 'Use the other approach.' }
    ])
    const ordinary = db.insertMessage({
      from: 'term_coord',
      to: mailboxHandle,
      runId: dispatch.run_id,
      subject: 'A regular update'
    })
    const reopened = harness.reopenDatabase()
    const select = () =>
      selectUnfilteredMailboxMessageIds(reopened, { mailboxHandle, runId: dispatch.run_id }, 25)
    expect(
      reopened
        .getUndeliveredUnreadMessages(mailboxHandle, undefined, { steerableOnly: true, limit: 25 })
        .map(({ id }) => id)
    ).toEqual([ordinary.id])
    expect(select()).toEqual([ordinary.id])

    allowTerminalMailAfterIdle(reopened, mailboxHandle, 25)

    expect(select()).toHaveLength(2)
  })

  it('keeps a waiting worker peek open after a replay nudge for held interrupt mail', async () => {
    const { db, runtime, ctx } = harness.setup()
    const terminal = 'term_worker_1'
    const task = db.createTask({ spec: 'terminal worker task' })
    const dispatch = createRootDispatch(db, task.id, terminal)
    const to = `dispatch:${dispatch.id}`
    const interrupt = { from: 'term_coord', to, subject: 'Pivot', interrupt: true }
    let recordedReceipt: unknown
    await harness.call('orchestration.send', interrupt, {
      ...ctx,
      recordMutationReceipt: (receipt) => {
        recordedReceipt = receipt
      }
    })

    const waiting = harness.call(
      'orchestration.check',
      { terminal, peek: true, wait: true, timeoutMs: 1000 },
      ctx
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(runtime.hasMessageWaiterFor(to, 'status')).toBe(true)
    expect(replayAcceptedSend(runtime, SendParams.parse(interrupt), recordedReceipt)).toBeDefined()
    await new Promise<void>((resolve) => setImmediate(resolve))

    await harness.call('orchestration.send', { from: 'term_coord', to, subject: 'Ordinary' }, ctx)
    await expect(waiting).resolves.toMatchObject({
      count: 1,
      messages: [{ subject: 'Ordinary' }]
    })
  })

  it('refuses a chat worker whose provider lacks turn-only interruptTurn without sending mail', async () => {
    rig = await createQueuedMessageTestRig({ supportsTurnInterrupt: false })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    const notifySpy = vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    const task = db.createTask({ spec: 'unsupported provider task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    await expect(
      harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Pivot',
          body: 'Should not be saved.',
          interrupt: true
        },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: "interrupt isn't supported for this agent yet; the message was not sent"
    })

    expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)
    expect(notifySpy).not.toHaveBeenCalled()
  })

  it('refuses an ACP chat worker before any effect and saves no message', async () => {
    rig = await createQueuedMessageTestRig({ supportsTurnInterrupt: false })
    setStructuredAgentSessionHost(rig.host)
    vi.spyOn(rig.host.mutations, 'supportsTurnInterrupt').mockReturnValue(false)
    const { db, runtime, ctx } = harness.setup()
    const notifySpy = vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const task = db.createTask({ spec: 'antigravity acp worker task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    await expect(
      harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Pivot ACP',
          body: 'Should not be saved.',
          interrupt: true
        },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: "interrupt isn't supported for this agent yet; the message was not sent"
    })

    expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)
    expect(notifySpy).not.toHaveBeenCalled()
    expect(rig.interruptTurn).not.toHaveBeenCalled()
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

    for (let index = 0; index < 12; index += 1) {
      await harness.call(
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
    }

    await eventually(() => expect(rig!.interruptTurn).toHaveBeenCalledTimes(1))
    releaseInterrupt?.()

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

  it('refuses a cold-startup chat worker when no structured host is installed and provider cannot be verified', async () => {
    setStructuredAgentSessionHost(null)
    const { db, runtime, ctx } = harness.setup()
    const notifySpy = vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const task = db.createTask({ spec: 'cold unsupported chat task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    await expect(
      harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Pivot',
          body: 'Should not be saved.',
          interrupt: true
        },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: "interrupt isn't supported for this agent yet; the message was not sent"
    })
    expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)
    expect(notifySpy).not.toHaveBeenCalled()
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
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only activeTurn.turnId read by interruptRunningChatWorkerTurnAndNudge.
        ({ activeTurn: { turnId: activeTurn } }) as ReturnType<
          QueuedMessageTestRig['host']['publishedWork']
        >
    )
    const firstInterrupt = Promise.withResolvers<{ cancelled: boolean; turnId?: string }>()
    rig.interruptTurn
      .mockImplementationOnce(() => firstInterrupt.promise)
      .mockImplementationOnce(async ({ turnId }) => ({ cancelled: true, turnId }))

    await harness.call(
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
    await Promise.resolve()
    await Promise.resolve()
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
