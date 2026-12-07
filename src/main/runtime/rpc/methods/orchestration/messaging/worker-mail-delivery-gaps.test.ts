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
  bounceUnreadWorkerMail,
  disposeStrandedWorkerMailMonitor,
  listActiveDispatchesWithUnreadMail,
  STRANDED_WORKER_MAIL_BOUNCE_MS,
  StrandedWorkerMailMonitor
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { eraseRpcMethods } from '../../../core'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'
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

  type Setup = ReturnType<typeof harness.setup>

  const makeWorker = (s: Setup, taskSpec: string, ready = true) => {
    const { dispatch } = s.db.createStartingWorkerDispatch({
      taskSpec,
      taskRunId: s.activeRunId!,
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
      maxDepth: 5,
      startOptions: { agent: 'codex' },
      runtimeEpoch: s.runtime.getRuntimeId()
    })
    if (ready) {
      s.db.markWorkerDispatchReady(dispatch.id)
    }
    return dispatch
  }

  const queueMail = (
    s: Setup,
    id: string,
    subject: string,
    opts?: {
      body?: string
      type?: 'status' | 'heartbeat' | 'handoff' | 'question'
      deliveryContract?: 'current_delivery' | 'legacy_direct' | 'audit_only'
    }
  ) =>
    s.db.insertMessage({
      from: 'term_coord',
      to: `dispatch:${id}`,
      subject,
      body: opts?.body ?? 'body',
      type: opts?.type ?? 'status',
      runId: s.activeRunId!,
      deliveryContract: opts?.deliveryContract ?? 'current_delivery'
    })

  const send = (s: Setup, params: Record<string, unknown>) =>
    harness.call('orchestration.send', { from: 'term_coord', body: 'msg', ...params }, s.ctx)

  const bouncesFor = (s: Setup, subject: string) =>
    s.db.getAllMessagesForHandle(`run:${s.activeRunId}`).filter((m) => m.subject === subject)
  const hasBounce = (
    s: Setup,
    needle: string,
    subject = 'Queued mail has not reached the worker'
  ) => bouncesFor(s, subject).some((m) => m.body.includes(needle))

  describe('Gap 1: permanently unreadable targets refuse synchronously before storage', () => {
    it('refuses not-read dispatch targets synchronously and stores nothing', async () => {
      const s = harness.setup()
      const task = s.db.createTask({ spec: 'coordinator context task' })
      const dispatch = s.db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_coord',
        assigneePaneKey: harness.coordinatorPaneKey,
        creator: { kind: 'system' },
        maxDepth: 5
      })
      vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((mailbox) =>
        mailbox === `dispatch:${dispatch.id}`
          ? { kind: 'not-read', terminal: 'term_coord', reads: `run:${s.activeRunId}` }
          : null
      )
      await expect(
        send(s, { from: 'term_sender', to: `dispatch:${dispatch.id}`, subject: 'Redirect' })
      ).rejects.toMatchObject({
        code: 'recipient_unreachable',
        data: { effectsApplied: false, hold: 'not-read' }
      })
      expect(s.db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)
    })

    it('refuses unreachable targets synchronously, allows relayed peer replies, and queues transient holds', async () => {
      const s = harness.setup()
      vi.spyOn(s.runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
        handle === 'term_coord'
          ? harness.coordinatorPaneKey
          : handle === 'term_remote'
            ? 'tab_rem:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
            : null
      )
      const holdSpy = vi
        .spyOn(s.runtime, 'readTerminalMailHold')
        .mockImplementation((mailbox) =>
          mailbox === 'term_remote' ? { kind: 'unreachable', terminal: 'term_remote' } : null
        )

      await expect(send(s, { to: 'term_remote', subject: 'Direct' })).rejects.toMatchObject({
        code: 'recipient_unreachable',
        data: { effectsApplied: false, hold: 'unreachable' }
      })
      expect(s.db.getAllMessagesForHandle('term_remote')).toHaveLength(0)

      // Direct peer mail refuses unreadable terminals; relayed replies (keepLegacyAttachedRouting) store without stalling relay backoff.
      const basePeer = {
        conversationId: 'conv_peer_1',
        senderLabel: 'Remote agent',
        subject: 'Peer reply',
        body: 'hello',
        to: 'term_remote',
        peerFingerprint: 'fp_peer_1',
        senderSnapshot: undefined
      }
      await expect(
        storePeerMailForAgent(s.runtime, { ...basePeer, messageId: 'msg_peer_direct' }, () => null)
      ).rejects.toMatchObject({ code: 'recipient_unreachable', data: { effectsApplied: false } })
      expect(s.db.getPeerMailMessage('msg_peer_direct')).toBeUndefined()

      await storePeerMailForAgent(
        s.runtime,
        { ...basePeer, messageId: 'msg_peer_relayed', keepLegacyAttachedRouting: true },
        () => null
      )
      expect(s.db.getPeerMailMessage('msg_peer_relayed')).toBeDefined()

      // Control: a transient hold (prompt) still queues and warns rather than refusing.
      holdSpy.mockImplementation((_mailbox, options) =>
        options?.ownershipOnly ? null : { kind: 'prompt' }
      )
      const receipt = await send(s, { to: 'term_remote', subject: 'Normal queued mail' })
      expect(receipt).toMatchObject({
        message: { id: expect.any(String) },
        warnings: expect.arrayContaining([
          expect.objectContaining({ code: 'recipient_delivery_held' })
        ])
      })
      expect(s.db.getAllMessagesForHandle('term_remote')).toHaveLength(2)
    })
  })

  describe('Gap 2: stopped worker with unread mail bounces once to coordinator', () => {
    it('bounces unread mail on stopped worker without duplicating across retries', () => {
      const s = harness.setup()
      const dispatch = makeWorker(s, 'worker task')
      queueMail(s, dispatch.id, 'Urgent redirect')
      s.db.beginWorkerStop(dispatch.id, s.runtime.getRuntimeId())
      s.db.settleWorkerStop(dispatch.id)

      continueAllUnreadWorkerMail(s.runtime, s.db)
      continueAllUnreadWorkerMail(s.runtime, s.db)

      const bounces = bouncesFor(s, 'Mail did not reach the stopped worker')
      expect(bounces).toHaveLength(1)
      expect(bounces[0]?.body).toContain('Urgent redirect')
      expect(bounces[0]?.body).toContain(`dispatch:${dispatch.id}`)
    })
  })

  describe('Gap 3: opt-in delivery=immediate mode refuses busy, held, and settled workers', () => {
    it('refuses a busy chat worker while keeping default queued delivery intact, and succeeds when idle', async () => {
      rig = await createQueuedMessageTestRig({ restartable: true })
      setStructuredAgentSessionHost(rig.host)
      const s = harness.setup()
      const dispatch = createRootDispatch(
        s.db,
        s.db.createTask({ spec: 'long chat task' }).id,
        CHAT_ASSIGNEE
      )
      const working = await rig.workingSend()
      await rig.settleAccepted(working, 'working')
      await providerTurn(rig, working, 'running')
      await eventually(() =>
        expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).toBe('working')
      )

      await expect(
        send(s, { to: `dispatch:${dispatch.id}`, subject: 'Stop now', delivery: 'immediate' })
      ).rejects.toMatchObject({
        code: 'recipient_busy',
        data: { effectsApplied: false, hold: 'busy' }
      })
      expect(s.db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)

      await providerTurn(rig, working, 'completed')
      await eventually(() =>
        expect(rig!.host.readStatusSummary(HOST_TEST_SESSION)?.status).not.toBe('working')
      )
      expect(
        await send(s, { to: `dispatch:${dispatch.id}`, subject: 'Now idle', delivery: 'immediate' })
      ).toMatchObject({ message: { id: expect.any(String) } })

      await providerTurn(rig, 'queued-turn', 'running')
      expect(
        await send(s, { to: `dispatch:${dispatch.id}`, subject: 'Normal follow-up' })
      ).toMatchObject({ message: { id: expect.any(String) } })
      expect(s.db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(2)
    })

    it('refuses busy/settled terminal workers and invalid immediate parameter combinations', async () => {
      const s = harness.setup()
      const dispatch = makeWorker(s, 'terminal task')
      vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((_mailbox, options) =>
        options?.immediate ? { kind: 'busy' } : null
      )
      await expect(
        send(s, { to: `dispatch:${dispatch.id}`, subject: 'Abort', delivery: 'immediate' })
      ).rejects.toMatchObject({
        code: 'recipient_busy',
        data: { effectsApplied: false, hold: 'busy' }
      })
      expect(s.db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toHaveLength(0)

      s.db.completeDispatch(dispatch.id)
      await expect(
        send(s, { to: `dispatch:${dispatch.id}`, subject: 'Too late', delivery: 'immediate' })
      ).rejects.toMatchObject({ code: 'dispatch_inactive' })

      const sendMethod = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
      expect(() =>
        sendMethod.params!.parse({
          to: 'dispatch:ctx_1',
          subject: 'x',
          interrupt: true,
          delivery: 'immediate'
        })
      ).toThrow('--delivery immediate cannot be combined with --interrupt.')
      expect(() =>
        sendMethod.params!.parse({ to: 'run:run_1', subject: 'x', delivery: 'immediate' })
      ).toThrow('--delivery immediate requires --to dispatch:<id>.')
      expect(() =>
        sendMethod.params!.parse({
          to: 'dispatch:ctx_1',
          subject: 'x',
          type: 'worker_done',
          body: 'done',
          delivery: 'immediate'
        })
      ).toThrow('--delivery immediate cannot be used with --type worker_done.')
    })
  })

  describe('Gap 4: stranded queued mail bounces when worker exits, fails start, or stays held', () => {
    it('bounces unread queued mail on unexpected exit or failed start without duplicating', () => {
      const s = harness.setup()
      const exiting = makeWorker(s, 'crashed worker task')
      queueMail(s, exiting.id, 'Important guidance')
      observeWorkerEnd(
        s.db,
        s.runtime.getRuntimeId(),
        s.db.getDispatchContextById(exiting.id)!,
        {
          fence: 'proc-1',
          from: 'term_worker',
          error: 'Process exited with code 1',
          options: { workerProcessExited: true },
          processExited: true,
          gone: { reason: 'exited', cause: 'code 1', lastOutput: undefined }
        },
        {
          getDb: () => s.db,
          isWaitingForMail: () => false,
          notify: (h, t) => s.runtime.notifyMessageArrived(h, t)
        }
      )
      expect(bouncesFor(s, 'Mail did not reach the ended worker')).toHaveLength(1)

      const failedStart = makeWorker(s, 'failed start task', false)
      queueMail(s, failedStart.id, 'Early guidance')
      const failedWorker = s.db.failWorkerStart(failedStart.id, 'agent_readiness', 'timed out')
      reportFailedWorkerStart(s.db, failedWorker, (h, t) => s.runtime.notifyMessageArrived(h, t))
      reportFailedWorkerStart(s.db, failedWorker, (h, t) => s.runtime.notifyMessageArrived(h, t))
      const all = bouncesFor(s, 'Mail did not reach the ended worker')
      expect(all).toHaveLength(2)
      expect(all.some((m) => m.body.includes('Early guidance'))).toBe(true)
    })

    it('bounces once when queued mail stays held unread past threshold, stays silent once read, and re-arms on startup', async () => {
      vi.useFakeTimers()
      const s = harness.setup()
      const dispatch = makeWorker(s, 'held worker task')
      vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((_mailbox, options) =>
        options?.ownershipOnly ? null : { kind: 'busy-program' }
      )

      await send(s, { to: `dispatch:${dispatch.id}`, subject: 'Held redirect' })
      await vi.advanceTimersByTimeAsync(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
      expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(1)

      await send(s, { to: `dispatch:${dispatch.id}`, subject: 'Second redirect' })
      const unread = s.db.getUnreadMessages(`dispatch:${dispatch.id}`)
      s.db.markAsRead(
        unread.map((m) => m.id),
        { kind: 'orca' }
      )
      await vi.advanceTimersByTimeAsync(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
      expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(1)

      // Startup recovery re-arms active dispatches that still have unread mail.
      const restored = makeWorker(s, 'restored held worker')
      queueMail(s, restored.id, 'Pre-restart mail')
      continueAllUnreadWorkerMail(s.runtime, s.db)
      await vi.advanceTimersByTimeAsync(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
      expect(hasBounce(s, 'Pre-restart mail')).toBe(true)
      disposeStrandedWorkerMailMonitor(s.runtime)
    })

    it('preserves earliest deadline, fences mid-await disposal, retries failed hold reads once, and resets on consumed batches', async () => {
      vi.useFakeTimers()
      const s = harness.setup()
      const d1 = makeWorker(s, 'starvation task')
      queueMail(s, d1.id, 'Initial held mail')
      const monitor = new StrandedWorkerMailMonitor(1000)
      const notify = (h: string, t: string) => s.runtime.notifyMessageArrived(h, t)

      const check1 = {
        getDb: () => s.db,
        dispatchId: d1.id,
        readHold: async () => ({ description: 'Held.' }),
        notify
      }
      monitor.arm(check1)
      await vi.advanceTimersByTimeAsync(700)
      monitor.arm(check1)
      await vi.advanceTimersByTimeAsync(350)
      expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(1)

      // Mid-await disposal suppresses writing a stale bounce.
      const fenced = makeWorker(s, 'fenced disposal task')
      queueMail(s, fenced.id, 'Fenced mail')
      let resolveHold!: (v: { description: string }) => void
      monitor.arm({
        getDb: () => s.db,
        dispatchId: fenced.id,
        readHold: () => new Promise((r) => (resolveHold = r)),
        notify
      })
      await vi.advanceTimersByTimeAsync(1000)
      monitor.dispose()
      resolveHold({ description: 'Stale hold' })
      await Promise.resolve()
      await Promise.resolve()
      expect(hasBounce(s, 'Fenced mail')).toBe(false)

      // Failed hold read schedules one bounded retry and bounces on recovery; persistent failure stops after 1 retry.
      const retried = makeWorker(s, 'retry hold task')
      queueMail(s, retried.id, 'Retried held mail')
      let attempts = 0
      monitor.arm({
        getDb: () => s.db,
        dispatchId: retried.id,
        readHold: async () => {
          attempts += 1
          if (attempts === 1) {
            throw new Error('transient hold read failure')
          }
          return { description: 'Still held after retry.' }
        },
        notify
      })
      await vi.advanceTimersByTimeAsync(1000)
      expect(attempts).toBe(1)
      expect(hasBounce(s, 'Retried held mail')).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(attempts).toBe(2)
      expect(hasBounce(s, 'Retried held mail')).toBe(true)

      const failing = makeWorker(s, 'always failing hold task')
      queueMail(s, failing.id, 'Always failing mail')
      let failAttempts = 0
      monitor.arm({
        getDb: () => s.db,
        dispatchId: failing.id,
        readHold: async () => {
          failAttempts += 1
          throw new Error('persistent failure')
        },
        notify
      })
      await vi.advanceTimersByTimeAsync(5000)
      expect(failAttempts).toBe(2)
      expect(hasBounce(s, 'Always failing mail')).toBe(false)

      // Consuming batch 1 before deadline resets timer for fresh batch 2.
      const batched = makeWorker(s, 'batch replacement task')
      const b1 = queueMail(s, batched.id, 'Batch 1 mail')
      const base = {
        getDb: () => s.db,
        dispatchId: batched.id,
        readHold: async () => ({ description: 'Held.' }),
        notify
      }
      monitor.arm({ ...base, messageId: b1.id })
      await vi.advanceTimersByTimeAsync(900)
      s.db.markAsRead([b1.id], { kind: 'orca' })
      const b2 = queueMail(s, batched.id, 'Batch 2 fresh mail')
      monitor.arm({ ...base, messageId: b2.id })
      await vi.advanceTimersByTimeAsync(150)
      expect(hasBounce(s, 'Batch 2 fresh mail')).toBe(false)
      await vi.advanceTimersByTimeAsync(900)
      expect(hasBounce(s, 'Batch 2 fresh mail')).toBe(true)
      monitor.dispose()
    })

    it('refuses unreadable group sends and rejects immediate sends racing dispatch settlement', async () => {
      const s = harness.setup()
      const unreadable = makeWorker(s, 'unreadable worker in run')
      const holdSpy = vi
        .spyOn(s.runtime, 'readTerminalMailHold')
        .mockImplementation((mailbox) =>
          mailbox === `dispatch:${unreadable.id}`
            ? { kind: 'not-read', terminal: 'term_w', reads: `run:${s.activeRunId}` }
            : null
        )
      await expect(send(s, { to: '@all', subject: 'Broadcast' })).rejects.toMatchObject({
        code: 'recipient_unreachable',
        data: { effectsApplied: false }
      })
      expect(s.db.getAllMessagesForHandle(`dispatch:${unreadable.id}`)).toHaveLength(0)

      const racing = makeWorker(s, 'racing immediate worker')
      holdSpy.mockReturnValue(null)
      vi.spyOn(s.runtime, 'readSleepingMailHold').mockImplementation(async () => {
        queueMicrotask(() => queueMicrotask(() => s.db.completeDispatch(racing.id)))
        return null
      })
      await expect(
        send(s, { to: `dispatch:${racing.id}`, subject: 'Late immediate', delivery: 'immediate' })
      ).rejects.toMatchObject({ code: 'dispatch_inactive' })
      expect(s.db.getAllMessagesForHandle(`dispatch:${racing.id}`)).toHaveLength(0)
    })

    it('uses narrow indexed per-type SQLite seeks without reading full bodies or scanning idx_inbox', () => {
      const s = harness.setup()
      const excludedOnly = makeWorker(s, 'excluded-only worker')
      const mixed = makeWorker(s, 'mixed-types worker')
      queueMail(s, excludedOnly.id, 'Legacy excluded', { deliveryContract: 'legacy_direct' })
      queueMail(s, excludedOnly.id, 'Heartbeat excluded', { type: 'heartbeat' })
      queueMail(s, mixed.id, 'Legacy before eligible', { deliveryContract: 'legacy_direct' })
      const oldestEligible = queueMail(s, mixed.id, 'Oldest handoff', {
        type: 'handoff',
        body: 'x'.repeat(20_000)
      })
      queueMail(s, mixed.id, 'Audit excluded', { type: 'question', deliveryContract: 'audit_only' })
      queueMail(s, mixed.id, 'Latest question', { type: 'question', body: 'y'.repeat(20_000) })

      const preparedMessagesSql: string[] = []
      const origPrepare = s.db.db.prepare.bind(s.db.db)
      const prepareSpy = vi.spyOn(s.db.db, 'prepare').mockImplementation((sql: string) => {
        if (/\bFROM\s+messages\b/i.test(sql) && !/^EXPLAIN\b/i.test(sql)) {
          preparedMessagesSql.push(sql)
        }
        return origPrepare(sql)
      })
      const getUnreadSpy = vi.spyOn(s.db, 'getUnreadMessages')

      expect(listActiveDispatchesWithUnreadMail(s.db)).toEqual([
        { dispatchId: mixed.id, messageId: oldestEligible.id }
      ])
      expect(
        bounceUnreadWorkerMail(
          s.db,
          mixed.id,
          'worker was stopped',
          (h, t) => s.runtime.notifyMessageArrived(h, t),
          'stopped'
        )
      ).toBe(true)
      prepareSpy.mockRestore()
      expect(getUnreadSpy).not.toHaveBeenCalled()
      expect(bouncesFor(s, 'Mail did not reach the stopped worker')[0]?.body).toContain(
        '2 queued messages (latest: "Latest question")'
      )

      const inboxQueries = preparedMessagesSql.filter((sql) =>
        /\bWHERE\b[\s\S]*\bto_handle\b/i.test(sql)
      )
      expect(inboxQueries.length).toBeGreaterThanOrEqual(3)
      for (const sql of inboxQueries) {
        const plan = origPrepare(`EXPLAIN QUERY PLAN ${sql}`).all()
        const details = plan
          .map((row) =>
            row && typeof row === 'object' && 'detail' in row ? String(row.detail) : ''
          )
          .join(' | ')
        expect(details).toContain('idx_messages_unread_current_inbox_type')
        expect(details).not.toContain('idx_inbox')
      }
    })
  })
})
