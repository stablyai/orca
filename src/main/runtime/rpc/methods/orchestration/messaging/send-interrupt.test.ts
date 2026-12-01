import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { resolveAgentStopWrites } from '../../../../../../shared/terminal/input/agent-smart-keys'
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
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  PTY_ID,
  TERMINAL_HANDLE
} from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import type { RpcContext } from '../../../core'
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
  runtime: ReturnType<ReturnType<typeof createOrchestrationRpcHarness>['setup']>['runtime']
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
  return delivery
}

describe('orchestration.send --interrupt', () => {
  const harness = createOrchestrationRpcHarness()
  let rig: QueuedMessageTestRig | null = null
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    if (rig) {
      await rig.dispose()
      rig = null
    }
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
    harness.cleanup()
    vi.restoreAllMocks()
  })

  it('interrupts a busy chat worker, delivers the message as its next turn, and keeps worker_done working', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    wireStructuredDelivery(db, runtime)

    const task = db.createTask({ spec: 'long chat task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(rig, working, 'running')
    await eventually(() =>
      expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
    )

    const dispatchedBefore = rig.dispatch.mock.calls.length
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

    await eventually(() => expect(rig!.cancelTurn).toHaveBeenCalledTimes(1))
    await providerTurn(rig, working, 'interrupted')

    await eventually(() => {
      expect(rig!.dispatch.mock.calls.length).toBeGreaterThan(dispatchedBefore)
      const nextText = lastDispatchedText(rig!)
      expect(nextText).toContain('Change course')
      expect(nextText).toContain('Do the new plan instead.')
    })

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

  it('interrupts a busy terminal worker before typing the mail pointer and keeps worker_done working', async () => {
    const db = createDatabase('send-interrupt-terminal-')
    const { runtime, write } = await createRuntime(db)
    cleanups.push(async () => {
      runtime.onPtyExit(PTY_ID, 0)
      await new Promise<void>((resolve) => setImmediate(resolve))
      db.close()
    })
    const sendMethod = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests invoke orchestration.send directly against the real runtime.
    const ctx = { runtime } as unknown as RpcContext

    const run = db.createRun({
      objective: 'terminal interrupt test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'coord:pane'
    })
    const task = db.createTask({ runId: run.id, spec: 'long terminal task' })
    const dispatch = createRootDispatch(db, task.id, TERMINAL_HANDLE)

    await driveToLiveIdle(runtime)
    // Mark the terminal agent as actively working.
    runtime.onPtyData(PTY_ID, '\x1b]0;⠋ Working on task\x07', 20)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    write.mockClear()

    await sendMethod.handler(
      sendMethod.params!.parse({
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Pivot',
        body: 'Switch to the new target.',
        interrupt: true
      }),
      ctx
    )

    await eventually(() => {
      const writes = write.mock.calls.map((call) => String(call[1]))
      expect(writes.indexOf('\x1b')).toBeGreaterThanOrEqual(0)
    })

    // Once the terminal agent stops its turn in response to Escape, normal mail wakes it.
    runtime.onPtyData(PTY_ID, '\x1b]0;Codex done\x07', 21)

    await eventually(() => {
      const writes = write.mock.calls.map((call) => String(call[1]))
      const interruptIndex = writes.indexOf('\x1b')
      const pointerIndex = writes.findIndex((chunk) => chunk.includes('orchestration check'))
      expect(interruptIndex).toBeGreaterThanOrEqual(0)
      expect(pointerIndex).toBeGreaterThan(interruptIndex)
    })

    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    await expect(
      sendMethod.handler(
        sendMethod.params!.parse({
          from: TERMINAL_HANDLE,
          subject: 'Done',
          body: 'Switched and finished.',
          type: 'worker_done',
          payload: JSON.stringify({
            taskId: task.id,
            dispatchId: dispatch.id,
            outcome: 'succeeded'
          })
        }),
        ctx
      )
    ).resolves.toMatchObject({ lifecycle: { action: 'completed' } })
  })

  it('sends normal mail without stopping an idle chat worker or an idle terminal worker', async () => {
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    wireStructuredDelivery(db, runtime)

    const chatTask = db.createTask({ spec: 'idle chat task' })
    const chatDispatch = createRootDispatch(db, chatTask.id, CHAT_ASSIGNEE)
    const cancelSpy = vi.spyOn(rig.host, 'cancel')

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
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(rig.cancelTurn).not.toHaveBeenCalled()

    const termDb = createDatabase('send-interrupt-idle-terminal-')
    const { runtime: termRuntime, write } = await createRuntime(termDb)
    cleanups.push(async () => {
      termRuntime.onPtyExit(PTY_ID, 0)
      await new Promise<void>((resolve) => setImmediate(resolve))
      termDb.close()
    })
    const sendMethod = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests invoke orchestration.send directly against the real runtime.
    const termCtx = { runtime: termRuntime } as unknown as RpcContext
    const termRun = termDb.createRun({
      objective: 'idle terminal test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'coord:pane'
    })
    const termTask = termDb.createTask({ runId: termRun.id, spec: 'idle terminal task' })
    const termDispatch = createRootDispatch(termDb, termTask.id, TERMINAL_HANDLE)

    await driveToLiveIdle(termRuntime)
    write.mockClear()

    await sendMethod.handler(
      sendMethod.params!.parse({
        from: 'term_coord',
        to: `dispatch:${termDispatch.id}`,
        subject: 'Idle ping',
        body: 'Normal mail only.',
        interrupt: true
      }),
      termCtx
    )

    await eventually(() => {
      const writes = write.mock.calls.map((call) => String(call[1]))
      expect(writes.some((chunk) => chunk.includes('orchestration check'))).toBe(true)
      expect(writes).not.toContain('\x03')
    })
  })

  it('delivers when the turn finishes if the provider ignores the stop and never holds the mailbox', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    rig.cancelTurn.mockResolvedValue({ cancelled: false })
    setStructuredAgentSessionHost(rig.host)
    const { db, runtime, ctx } = harness.setup()
    wireStructuredDelivery(db, runtime)

    const task = db.createTask({ spec: 'unstoppable turn' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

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
        subject: 'After ignored stop',
        body: 'Still must arrive.',
        interrupt: true
      },
      ctx
    )
    expect(receipt).toMatchObject({ message: { id: expect.any(String) } })
    await eventually(() => expect(rig!.cancelTurn).toHaveBeenCalledTimes(1))

    // Provider ignores cancel and later completes the turn on its own.
    await providerTurn(rig, working, 'completed')

    await eventually(() => {
      expect(rig!.dispatch.mock.calls.length).toBeGreaterThan(dispatchedBefore)
      const nextText = lastDispatchedText(rig!)
      expect(nextText).toContain('After ignored stop')
      expect(nextText).toContain('Still must arrive.')
    })
  })

  it('does not cold-open an unopened chat worker', async () => {
    rig = await createQueuedMessageTestRig()
    // Evict the session from memory so the chat exists in the store but is unopened.
    await rig.host.close(HOST_TEST_SESSION, 'evict')
    expect(rig.host.hasSession(HOST_TEST_SESSION)).toBe(false)
    setStructuredAgentSessionHost(rig.host)

    const { db, runtime, ctx } = harness.setup()
    const notifySpy = vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const cancelSpy = vi.spyOn(rig.host, 'cancel')
    const attachSpy = vi.spyOn(rig.host, 'attach')

    const task = db.createTask({ spec: 'unopened chat task' })
    const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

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

    expect(cancelSpy).not.toHaveBeenCalled()
    expect(attachSpy).not.toHaveBeenCalled()
    expect(rig.host.hasSession(HOST_TEST_SESSION)).toBe(false)
    expect(notifySpy).toHaveBeenCalledWith(`dispatch:${dispatch.id}`, 'status')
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

  it('uses safe per-agent terminal stop keys and bounds concurrent chat stops to one in-flight call', async () => {
    expect(resolveAgentStopWrites('claude')).toEqual(['\x1b'])
    expect(resolveAgentStopWrites('codex')).toEqual(['\x1b'])
    expect(resolveAgentStopWrites('opencode')).toEqual(['\x1b', '\x1b'])
    expect(resolveAgentStopWrites(undefined)).toEqual(['\x03'])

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

    let releaseCancel: (() => void) | undefined
    const cancelSpy = vi.spyOn(rig.host, 'cancel').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseCancel = () =>
            resolve({
              ok: true,
              replayed: false,
              fence: 1,
              cursor: { epoch: 'e', sequence: 1 },
              value: { cancelled: true }
            })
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

    expect(cancelSpy).toHaveBeenCalledTimes(1)
    releaseCancel?.()
  })
})
