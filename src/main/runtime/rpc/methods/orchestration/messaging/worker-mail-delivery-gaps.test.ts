import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { observeWorkerEnd } from '../../../../orchestration/workers/lifecycle/worker-exit-observation'
import { reportFailedWorkerStart } from '../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import {
  disposeStrandedWorkerMailMonitor,
  STRANDED_WORKER_MAIL_BOUNCE_MS
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { eraseRpcMethods } from '../../../core'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'
import { continueAllUnreadWorkerMail } from './settled-worker-follow-through'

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

describe('worker-mail silent-drop delivery guarantees', () => {
  const harness = createOrchestrationRpcHarness()
  let rig: QueuedMessageTestRig | null = null

  afterEach(async () => {
    vi.useRealTimers()
    setStructuredAgentSessionHost(null)
    if (rig) {
      await rig.dispose()
      rig = null
    }
    harness.cleanup()
    vi.restoreAllMocks()
  })

  describe('Gap 1: permanently unreadable targets refuse synchronously before storage', () => {
    it('refuses not-read dispatch targets synchronously and stores nothing', async () => {
      const { db, runtime, ctx, activeRunId } = harness.setup()
      const task = db.createTask({ spec: 'coordinator context task' })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_coord',
        assigneePaneKey: harness.coordinatorPaneKey,
        creator: { kind: 'system' },
        maxDepth: 5
      })
      vi.spyOn(runtime, 'readTerminalMailboxOwnershipHold').mockImplementation((mailbox) =>
        mailbox === `dispatch:${dispatch.id}`
          ? { kind: 'not-read', terminal: 'term_coord', reads: `run:${activeRunId}` }
          : null
      )

      await expect(
        harness.call(
          'orchestration.send',
          {
            from: 'term_sender',
            to: `dispatch:${dispatch.id}`,
            subject: 'Redirect',
            body: 'Please pivot'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'recipient_unreachable',
        data: { effectsApplied: false, hold: 'not-read' }
      })

      expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)
    })

    it('refuses unreachable targets synchronously and preserves queued delivery for transient holds', async () => {
      const { db, runtime, ctx } = harness.setup()
      vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
        handle === 'term_coord'
          ? harness.coordinatorPaneKey
          : handle === 'term_remote'
            ? 'tab_rem:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
            : null
      )
      vi.spyOn(runtime, 'readTerminalMailboxOwnershipHold').mockImplementation((mailbox) =>
        mailbox === 'term_remote' ? { kind: 'unreachable', terminal: 'term_remote' } : null
      )

      await expect(
        harness.call(
          'orchestration.send',
          {
            from: 'term_coord',
            to: 'term_remote',
            subject: 'Direct',
            body: 'Cannot read'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'recipient_unreachable',
        data: { effectsApplied: false, hold: 'unreachable' }
      })
      expect(db.getAllMessagesForHandle('term_remote')).toHaveLength(0)

      // Control: a transient hold (prompt) still queues and warns rather than refusing.
      vi.spyOn(runtime, 'readTerminalMailboxOwnershipHold').mockReturnValue(null)
      vi.spyOn(runtime, 'readTerminalMailHold').mockReturnValue({ kind: 'prompt' })
      const receipt = await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: 'term_remote',
          subject: 'Normal queued mail',
          body: 'Waits for prompt'
        },
        ctx
      )
      expect(receipt).toMatchObject({
        message: { id: expect.any(String) },
        warnings: expect.arrayContaining([
          expect.objectContaining({ code: 'recipient_delivery_held' })
        ])
      })
      expect(db.getAllMessagesForHandle('term_remote')).toHaveLength(1)
    })
  })

  describe('Gap 2: stopped worker with unread mail bounces once to coordinator', () => {
    it('bounces unread mail on stopped worker without duplicating across retries', async () => {
      const { db, runtime, activeRunId } = harness.setup()
      const { dispatch } = db.createStartingWorkerDispatch({
        taskSpec: 'worker task',
        taskRunId: activeRunId!,
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
        maxDepth: 5,
        startOptions: { agent: 'codex' },
        runtimeEpoch: runtime.getRuntimeId()
      })
      db.markWorkerDispatchReady(dispatch.id)
      db.insertMessage({
        from: 'term_coord',
        to: `dispatch:${dispatch.id}`,
        subject: 'Urgent redirect',
        body: 'Stop pushing that branch',
        type: 'status',
        runId: activeRunId!,
        deliveryContract: 'current_delivery'
      })
      db.beginWorkerStop(dispatch.id, runtime.getRuntimeId())
      db.settleWorkerStop(dispatch.id)

      continueAllUnreadWorkerMail(runtime, db)
      continueAllUnreadWorkerMail(runtime, db)
      await new Promise((resolve) => setTimeout(resolve, 20))

      const bounces = db
        .getAllMessagesForHandle(`run:${activeRunId}`)
        .filter((m) => m.subject === 'Mail did not reach the stopped worker')
      expect(bounces).toHaveLength(1)
      expect(bounces[0]?.body).toContain('Urgent redirect')
      expect(bounces[0]?.body).toContain(`dispatch:${dispatch.id}`)
    })
  })

  describe('Gap 3: opt-in delivery=immediate mode refuses busy, held, and settled workers', () => {
    it('refuses a busy chat worker while keeping default queued delivery intact, and succeeds when idle', async () => {
      rig = await createQueuedMessageTestRig({ restartable: true })
      setStructuredAgentSessionHost(rig.host)
      const { db, ctx } = harness.setup()
      const task = db.createTask({ spec: 'long chat task' })
      const dispatch = createRootDispatch(db, task.id, CHAT_ASSIGNEE)

      const working = await rig.workingSend()
      await rig.settleAccepted(working, 'working')
      await providerTurn(rig, working, 'running')
      await eventually(() =>
        expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
      )

      await expect(
        harness.call(
          'orchestration.send',
          {
            from: 'term_coord',
            to: `dispatch:${dispatch.id}`,
            subject: 'Stop now',
            body: 'Do not push',
            delivery: 'immediate'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'recipient_busy',
        data: { effectsApplied: false, hold: 'busy' }
      })
      expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)

      // Default queued mode still stores safely behind the active turn.
      const queued = await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Normal follow-up',
          body: 'Handle after turn'
        },
        ctx
      )
      expect(queued).toMatchObject({ message: { id: expect.any(String) } })
      expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(1)

      // Once the active turn completes, immediate delivery succeeds.
      await providerTurn(rig, working, 'completed')
      await eventually(() =>
        expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).not.toBe('working')
      )
      const immediate = await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Now idle',
          body: 'Deliver live',
          delivery: 'immediate'
        },
        ctx
      )
      expect(immediate).toMatchObject({ message: { id: expect.any(String) } })
      expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(2)
    })

    it('refuses a busy/held terminal worker and never resurrects a finished worker', async () => {
      const { db, runtime, ctx, activeRunId } = harness.setup()
      const { dispatch } = db.createStartingWorkerDispatch({
        taskSpec: 'terminal task',
        taskRunId: activeRunId!,
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
        maxDepth: 5,
        startOptions: { agent: 'codex' },
        runtimeEpoch: runtime.getRuntimeId()
      })
      db.markWorkerDispatchReady(dispatch.id)
      vi.spyOn(runtime, 'readTerminalMailHold').mockImplementation((_mailbox, options) =>
        options?.immediate ? { kind: 'busy' } : null
      )

      await expect(
        harness.call(
          'orchestration.send',
          {
            from: 'term_coord',
            to: `dispatch:${dispatch.id}`,
            subject: 'Abort',
            body: 'Stop right now',
            delivery: 'immediate'
          },
          ctx
        )
      ).rejects.toMatchObject({
        code: 'recipient_busy',
        data: { effectsApplied: false, hold: 'busy' }
      })
      expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)

      // Settled worker must refuse as dispatch_inactive without launching a follow-up.
      db.completeDispatch(dispatch.id)
      await expect(
        harness.call(
          'orchestration.send',
          {
            from: 'term_coord',
            to: `dispatch:${dispatch.id}`,
            subject: 'Too late',
            body: 'Do not restart',
            delivery: 'immediate'
          },
          ctx
        )
      ).rejects.toMatchObject({ code: 'dispatch_inactive' })
    })

    it('rejects invalid --delivery immediate combinations at parameter validation', () => {
      const sendMethod = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
      expect(() =>
        sendMethod.params!.parse({
          to: 'dispatch:ctx_1',
          subject: 'Conflict',
          interrupt: true,
          delivery: 'immediate'
        })
      ).toThrow('--delivery immediate cannot be combined with --interrupt.')
      expect(() =>
        sendMethod.params!.parse({
          to: 'run:run_1',
          subject: 'Wrong target',
          delivery: 'immediate'
        })
      ).toThrow('--delivery immediate requires --to dispatch:<id>.')
      expect(() =>
        sendMethod.params!.parse({
          to: 'dispatch:ctx_1',
          subject: 'Lifecycle',
          type: 'worker_done',
          body: 'done',
          delivery: 'immediate'
        })
      ).toThrow('--delivery immediate cannot be used with --type worker_done.')
    })
  })

  describe('Gap 4: stranded queued mail bounces when worker exits, fails start, or stays held', () => {
    it('bounces unread queued mail when a worker exits unexpectedly or fails start, and stays silent with no unread mail', () => {
      const { db, runtime, activeRunId } = harness.setup()
      const { dispatch: exiting } = db.createStartingWorkerDispatch({
        taskSpec: 'crashed worker task',
        taskRunId: activeRunId!,
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
        maxDepth: 5,
        startOptions: { agent: 'codex' },
        runtimeEpoch: runtime.getRuntimeId()
      })
      db.markWorkerDispatchReady(exiting.id)
      db.insertMessage({
        from: 'term_coord',
        to: `dispatch:${exiting.id}`,
        subject: 'Important guidance',
        body: 'Use the new API',
        type: 'status',
        runId: activeRunId!,
        deliveryContract: 'current_delivery'
      })

      observeWorkerEnd(
        db,
        runtime.getRuntimeId(),
        db.getDispatchContextById(exiting.id)!,
        {
          fence: 'proc-1',
          from: 'term_worker',
          error: 'Process exited with code 1',
          options: { workerProcessExited: true },
          processExited: true,
          gone: { reason: 'exited', cause: 'code 1', lastOutput: undefined }
        },
        {
          getDb: () => db,
          isWaitingForMail: () => false,
          notify: (handle, type) => runtime.notifyMessageArrived(handle, type)
        }
      )

      const exitBounces = db
        .getAllMessagesForHandle(`run:${activeRunId}`)
        .filter((m) => m.subject === 'Mail did not reach the ended worker')
      expect(exitBounces).toHaveLength(1)
      expect(exitBounces[0]?.body).toContain('Important guidance')

      // Failed worker start with queued unread mail also bounces once.
      const { dispatch: failedStart } = db.createStartingWorkerDispatch({
        taskSpec: 'failed start task',
        taskRunId: activeRunId!,
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
        maxDepth: 5,
        startOptions: { agent: 'codex' },
        runtimeEpoch: runtime.getRuntimeId()
      })
      db.insertMessage({
        from: 'term_coord',
        to: `dispatch:${failedStart.id}`,
        subject: 'Early guidance',
        body: 'Check env vars',
        type: 'status',
        runId: activeRunId!,
        deliveryContract: 'current_delivery'
      })
      const failedWorker = db.failWorkerStart(failedStart.id, 'agent_readiness', 'timed out')
      reportFailedWorkerStart(db, failedWorker, (h, t) => runtime.notifyMessageArrived(h, t))
      reportFailedWorkerStart(db, failedWorker, (h, t) => runtime.notifyMessageArrived(h, t))

      const allEndedBounces = db
        .getAllMessagesForHandle(`run:${activeRunId}`)
        .filter((m) => m.subject === 'Mail did not reach the ended worker')
      expect(allEndedBounces).toHaveLength(2)
      expect(allEndedBounces.some((m) => m.body.includes('Early guidance'))).toBe(true)
    })

    it('bounces once when queued mail stays held unread past the threshold, and stays silent once read', async () => {
      vi.useFakeTimers()
      const { db, runtime, ctx, activeRunId } = harness.setup()
      const { dispatch } = db.createStartingWorkerDispatch({
        taskSpec: 'held worker task',
        taskRunId: activeRunId!,
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
        maxDepth: 5,
        startOptions: { agent: 'codex' },
        runtimeEpoch: runtime.getRuntimeId()
      })
      db.markWorkerDispatchReady(dispatch.id)
      vi.spyOn(runtime, 'readTerminalMailboxOwnershipHold').mockReturnValue(null)
      vi.spyOn(runtime, 'readTerminalMailHold').mockReturnValue({ kind: 'busy-program' })

      await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Held redirect',
          body: 'Please stop'
        },
        ctx
      )

      await vi.advanceTimersByTimeAsync(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
      const bounces = db
        .getAllMessagesForHandle(`run:${activeRunId}`)
        .filter((m) => m.subject === 'Queued mail has not reached the worker')
      expect(bounces).toHaveLength(1)
      expect(bounces[0]?.body).toContain('Held redirect')

      // Sending a second message that gets read before the threshold triggers no second bounce.
      const second = (await harness.call(
        'orchestration.send',
        {
          from: 'term_coord',
          to: `dispatch:${dispatch.id}`,
          subject: 'Second redirect',
          body: 'Will be read'
        },
        ctx
      )) as { message: { id: string } }
      const unreadIds = db.getUnreadMessages(`dispatch:${dispatch.id}`).map((m) => m.id)
      db.markAsRead(unreadIds, { kind: 'orca' })
      expect(unreadIds).toContain(second.message.id)

      await vi.advanceTimersByTimeAsync(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
      const bouncesAfterRead = db
        .getAllMessagesForHandle(`run:${activeRunId}`)
        .filter((m) => m.subject === 'Queued mail has not reached the worker')
      expect(bouncesAfterRead).toHaveLength(1)
      disposeStrandedWorkerMailMonitor(runtime)
    })
  })
})
