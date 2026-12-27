import { afterEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { QueuedMessageTestRig } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { getFollowUpDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import {
  createWorkerReleaseFixture,
  deferred,
  isStartReceipt
} from '../worker/release/worker-release.test-fixture'
import { afterWorkerStartWait } from '../worker/start/readiness/worker-start-waits'
import { observeWorkerEnd } from '../../../../orchestration/workers/lifecycle/worker-exit-observation'
import { reportFailedWorkerStart } from '../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import {
  bounceUnreadWorkerMail,
  disposeStrandedWorkerMailMonitor,
  listActiveDispatchesWithUnreadMail,
  STRANDED_WORKER_MAIL_BOUNCE_MS,
  StrandedWorkerMailMonitor
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { continueAllUnreadWorkerMail } from './settled-worker-follow-through'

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
    const { dispatch } = s.db.workerStarts.createStartingWorkerDispatch({
      taskSpec,
      taskRunId: s.activeRunId!,
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
      maxDepth: 5,
      startOptions: { agent: 'codex' },
      runtimeEpoch: s.runtime.getRuntimeId()
    })
    if (ready) {
      s.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    }
    return dispatch
  }
  const queueMail = (
    s: Pick<Setup, 'db' | 'activeRunId'>,
    id: string,
    subject: string,
    type: 'status' | 'heartbeat' | 'handoff' | 'question' = 'status',
    deliveryContract: 'current_delivery' | 'legacy_direct' | 'audit_only' = 'current_delivery',
    body = 'body'
  ) =>
    s.db.messages.insertMessage({
      from: 'term_coord',
      to: `dispatch:${id}`,
      subject,
      body,
      type,
      runId: s.activeRunId!,
      deliveryContract
    })
  const send = (s: Setup, to: string, subject: string, extra?: Record<string, unknown>) =>
    harness.call(
      'orchestration.send',
      { from: 'term_coord', to, subject, body: 'msg', ...extra },
      s.ctx
    )
  const expectRefused = (p: Promise<unknown>, code: string, hold?: string) =>
    expect(p).rejects.toMatchObject({
      code,
      data: { effectsApplied: false, ...(hold ? { hold } : {}) }
    })
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const mailCount = (s: Setup, handle: string) => s.db.inbox.getAllMessagesForHandle(handle).length
  const bouncesFor = (s: Setup, subject: string) =>
    s.db.inbox.getAllMessagesForHandle(`run:${s.activeRunId}`).filter((m) => m.subject === subject)
  const hasBounce = (
    s: Setup,
    needle: string,
    subject = 'Queued mail has not reached the worker'
  ) => bouncesFor(s, subject).some((m) => m.body.includes(needle))
  type WorkerFixture = ReturnType<typeof createWorkerReleaseFixture>
  const failStart = ({ runtime }: WorkerFixture, failedStage?: string) => {
    if (failedStage === 'terminal_create') {
      vi.mocked(runtime.parts.launches.createTerminal).mockRejectedValueOnce(
        new Error('No terminal')
      )
    } else if (failedStage === 'agent_readiness') {
      vi.mocked(runtime.parts.input.waitForTerminal).mockResolvedValueOnce({
        handle: 'term_worker',
        condition: 'tui-idle',
        satisfied: false,
        status: 'exited',
        exitCode: 1
      })
    } else if (failedStage === 'dispatch_input') {
      vi.mocked(runtime.parts.input.sendTerminalAgentPrompt).mockRejectedValueOnce(
        new Error('Brief refused')
      )
    }
  }
  const startCopilot = async (fixture: WorkerFixture, tier?: string) => {
    const { runtime, call } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal preflight only reads settings here.
    vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
      getSettings: () => ({ agentDefaultSurface: 'terminal' })
    } as never)
    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: 'repo::worktree',
      path: '/worktree',
      repo: null,
      folderWorkspace: null,
      connectionId: null
    })
    const started = await call('orchestration.workerStart', {
      spec: 'Original task',
      from: 'term_coord',
      agent: 'copilot',
      copilotContext: tier
    })
    if (!isStartReceipt(started)) {
      throw new Error('Expected a Copilot worker receipt')
    }
    vi.mocked(runtime.parts.agents.isTerminalRunningAgent).mockResolvedValue(false)
    const { dispatchId } = started
    const sendAgain = () =>
      call('orchestration.send', {
        from: 'term_coord',
        to: `dispatch:${dispatchId}`,
        subject: 'Continue',
        body: 'Continue the work'
      })
    return { ...started, sendAgain }
  }

  it.each([
    { end: 'terminal_create' },
    { end: 'agent_readiness' },
    { end: 'dispatch_input' },
    { end: 'crashed' },
    { end: 'crashed', retry: true },
    { end: 'stopped', retry: true },
    { end: 'crashed', retry: true, omit: true }
  ])(
    'remembers the original Copilot context after $end (retry $retry, omitted $omit)',
    async ({ end, retry, omit }) => {
      const fixture = createWorkerReleaseFixture()
      const { db, runtime } = fixture
      try {
        failStart(fixture, end)
        const { dispatchId, state, sendAgain } = await startCopilot(
          fixture,
          omit ? undefined : 'long_context'
        )
        if (end === 'crashed') {
          expect(state).toBe('ready')
          db.dispatchCompletion.failDispatch(dispatchId, 'crash', { workerProcessExited: true })
        } else if (end === 'stopped') {
          db.workerStops.beginWorkerStop(dispatchId, runtime.getRuntimeId())
          db.workerStops.settleWorkerStop(dispatchId)
        } else {
          expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
            state: 'failed',
            stage: end
          })
        }
        if (retry) {
          failStart(fixture, 'dispatch_input')
          const failure = await sendAgain()
          expect(failure).toMatchObject({ state: 'failed', stage: 'dispatch_input' })
          if (omit) {
            expect(failure).not.toHaveProperty('warning')
          } else {
            expect(failure).toHaveProperty('warning', expect.any(String))
          }
        }
        const receipt = await sendAgain()
        expect(receipt).toMatchObject({ state: 'ready', delivery: 'started_fresh' })
        if (omit) {
          expect(receipt).not.toHaveProperty('warning')
        } else {
          expect(receipt).toMatchObject({ warning: expect.any(String) })
        }
      } finally {
        db.close()
      }
    }
  )

  it.each([
    { stage: 'terminal_create' },
    { stage: 'agent_readiness' },
    { stage: 'dispatch_input' },
    { stage: 'pending_exit' },
    { stage: 'pending_stop' },
    { stage: 'pending_stop', send: true },
    { stage: 'pending_stop', omit: true }
  ])(
    'warns on fresh send and recovery after $stage (send $send, omitted $omit)',
    async ({ stage, send, omit }) => {
      const fixture = createWorkerReleaseFixture()
      const { db, runtime, activeRunId, call } = fixture
      try {
        const { dispatchId, sendAgain } = await startCopilot(
          fixture,
          omit ? undefined : 'long_context'
        )
        db.workerReports.settleWorkerReport({
          taskId: db.dispatches.getDispatchContextById(dispatchId)!.task_id,
          dispatchId,
          outcome: 'succeeded',
          result: 'done'
        })
        const pending = stage.startsWith('pending') ? deferred<never>() : null
        if (pending) {
          vi.mocked(runtime.parts.input.waitForTerminal)
            .mockRejectedValueOnce(new Error('timeout'))
            .mockReturnValueOnce(pending.promise)
        } else {
          failStart(fixture, stage)
        }
        const first = await sendAgain()
        const followUp = getFollowUpDispatch(db, dispatchId)!
        expect(first).toMatchObject({
          delivery: 'started_fresh',
          state: pending ? 'starting' : 'failed',
          stage: pending ? 'awaiting_agent' : stage
        })
        if (pending) {
          const ended = new Promise<void>((resolve) =>
            afterWorkerStartWait(followUp.id, 'test', resolve)
          )
          if (stage === 'pending_stop') {
            db.workerStops.beginWorkerStop(followUp.id, runtime.getRuntimeId())
            db.workerStops.settleWorkerStop(followUp.id)
          }
          pending.reject(new Error('terminal_exited'))
          await ended
          expect(db.workerDispatches.getWorkerDispatch(followUp.id)?.state).toBe(
            stage === 'pending_stop' ? 'stopped' : 'failed'
          )
        }
        const retry = send
          ? await sendAgain()
          : await call('orchestration.workerStart', {
              from: 'term_coord',
              task: followUp.task_id,
              retryOf: followUp.id
            })
        expect(retry).toMatchObject({ state: 'ready' })
        expect(retry).not.toHaveProperty('launch.requested.copilotContext')
        for (const receipt of [first, retry]) {
          if (omit) {
            expect(receipt).not.toHaveProperty('warning')
          } else {
            expect.soft(receipt).toHaveProperty('warning', expect.any(String))
          }
        }
        expect(
          db.inbox.getAllMessages(`run:${activeRunId}`).filter((m) => m.type === 'status')
        ).toHaveLength(0)
      } finally {
        db.close()
      }
    }
  )

  it.each([
    { tier: undefined },
    { tier: 'long_context', unknown: true },
    { tier: 'long_context', unknown: true, direct: true },
    { tier: 'long_context' },
    { tier: 'long_context', failedStage: 'terminal_create' },
    { tier: 'long_context', failedStage: 'agent_readiness' },
    { tier: 'long_context', failedStage: 'dispatch_input' },
    { tier: 'long_context', failedStage: 'terminal_create', direct: true, crashAfterReady: true },
    { tier: 'long_context', failedStage: 'agent_readiness', direct: true },
    { tier: 'long_context', failedStage: 'dispatch_input', direct: true }
  ])(
    'continues unread mail once and reports only a lost Copilot context ($tier, failed $failedStage, direct $direct, uncertain $unknown)',
    async ({ tier, failedStage, direct, unknown, crashAfterReady }) => {
      const fixture = createWorkerReleaseFixture()
      const { db, runtime, activeRunId } = fixture
      try {
        const { dispatchId, state, sendAgain } = await startCopilot(fixture, tier)
        expect(state).toBe('ready')
        const queued = queueMail(fixture, dispatchId, 'Continue this work')
        const finish = (id: string) =>
          db.workerReports.settleWorkerReport({
            taskId: db.dispatches.getDispatchContextById(id)!.task_id,
            dispatchId: id,
            outcome: 'succeeded',
            result: 'done'
          })
        finish(dispatchId)
        failStart(fixture, failedStage)
        // Losing the coordinator wake must not lose the notice or reopen settled mail.
        vi.mocked(runtime.parts.mail.notifyMessageArrived).mockImplementation((handle, type) => {
          if (handle === `run:${activeRunId}` && type === 'status') {
            throw new Error('Coordinator offline')
          }
        })
        const notices = () =>
          db.inbox.getAllMessages(`run:${activeRunId}`).filter((m) => m.type === 'status')
        const resume = async (id: string) => {
          continueAllUnreadWorkerMail(runtime, db)
          await vi.waitFor(() =>
            expect(db.dispatches.getDispatchContextById(id)?.follow_up_mail_at).toBeNull()
          )
          return getFollowUpDispatch(db, id)!
        }
        if (unknown) {
          vi.mocked(runtime.parts.input.sendTerminalAgentPrompt).mockRejectedValueOnce(
            Object.assign(new Error('Delivery unknown'), { code: 'operation_unknown' })
          )
          if (direct) {
            expect(await sendAgain()).toMatchObject({
              state: 'outcome_unknown',
              warning: expect.any(String)
            })
          } else {
            await resume(dispatchId)
          }
          const attempt = getFollowUpDispatch(db, dispatchId)!
          expect(db.workerDispatches.getWorkerDispatch(attempt.id)?.state).toBe('start_unknown')
          expect(db.inbox.getMessageById(queued.id)).toMatchObject({
            to_handle: `dispatch:${attempt.id}`,
            read: 0
          })
          expect(notices()).toHaveLength(direct ? 0 : 1)
          return
        }
        let next = await resume(dispatchId)
        if (failedStage) {
          expect(db.workerDispatches.getWorkerDispatch(next.id)).toMatchObject({
            state: 'failed',
            stage: failedStage
          })
          expect(db.inbox.getMessageById(queued.id)).toMatchObject({
            to_handle: `dispatch:${next.id}`,
            read: 0
          })
          expect(notices()).toHaveLength(0)
          if (direct) {
            expect(await sendAgain()).toMatchObject({
              state: 'ready',
              delivery: 'started_fresh',
              warning: expect.any(String)
            })
            next = getFollowUpDispatch(db, next.id)!
          } else {
            next = await resume(next.id)
          }
        }
        expect(db.workerDispatches.getWorkerDispatch(next.id)?.state).toBe('ready')
        expect(db.inbox.getMessageById(queued.id)).toMatchObject({
          to_handle: `dispatch:${next.id}`,
          read: 0
        })
        continueAllUnreadWorkerMail(runtime, db)
        expect(notices()).toHaveLength(tier && !direct ? 1 : 0)
        if (tier && !direct) {
          expect(notices()[0].from_handle).toBe(`dispatch:${next.id}`)
          expect(JSON.parse(notices()[0].payload!)).toEqual({ dispatchId: next.id })
        }
        if (direct) {
          db.inbox.markAsRead([queued.id], { kind: 'orca' })
          if (crashAfterReady) {
            db.dispatchCompletion.failDispatch(next.id, 'crash', { workerProcessExited: true })
          } else {
            finish(next.id)
          }
          const later = await sendAgain()
          expect(later).toMatchObject({ state: 'ready', delivery: 'started_fresh' })
          expect(later).not.toHaveProperty('warning')
        }
      } finally {
        db.close()
      }
    }
  )
  it('refuses not-read/unreachable targets, allows relayed peer replies, and queues transient holds', async () => {
    const s = harness.setup()
    const notRead = s.db.dispatches.createDispatchContext({
      taskId: s.db.tasks.createTask({ spec: 'coord ctx' }).id,
      assigneeHandle: 'term_coord',
      assigneePaneKey: harness.coordinatorPaneKey,
      creator: { kind: 'system' },
      maxDepth: 5
    })
    vi.spyOn(s.runtime.parts.records, 'getTerminalPaneKey').mockImplementation((h) =>
      h === 'term_coord'
        ? harness.coordinatorPaneKey
        : h === 'term_remote'
          ? 'tab_rem:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
          : null
    )
    const toNotRead = `dispatch:${notRead.id}`
    const holdSpy = vi
      .spyOn(s.runtime, 'readTerminalMailHold')
      .mockImplementation((mailbox) =>
        mailbox === toNotRead
          ? { kind: 'not-read', terminal: 'term_coord', reads: `run:${s.activeRunId}` }
          : mailbox === 'term_remote'
            ? { kind: 'unreachable', terminal: 'term_remote' }
            : null
      )
    await expectRefused(
      send(s, toNotRead, 'Redirect', { from: 'term_sender' }),
      'recipient_unreachable',
      'not-read'
    )
    expect(mailCount(s, toNotRead)).toBe(0)
    await expectRefused(send(s, 'term_remote', 'Direct'), 'recipient_unreachable', 'unreachable')
    expect(mailCount(s, 'term_remote')).toBe(0)
    const peer = {
      conversationId: 'conv_peer_1',
      senderLabel: 'Remote agent',
      subject: 'Peer reply',
      body: 'hello',
      to: 'term_remote',
      peerFingerprint: 'fp_peer_1',
      senderSnapshot: undefined
    }
    const deliverPeer = (id: string, keep?: true) =>
      storePeerMailForAgent(
        s.runtime,
        { ...peer, messageId: id, ...(keep ? { noSenderToRefuse: true } : {}) },
        () => null
      )
    await expectRefused(deliverPeer('msg_peer_direct'), 'recipient_unreachable')
    expect(s.db.peerMail.getPeerMailMessage('msg_peer_direct')).toBeUndefined()
    await deliverPeer('msg_peer_relayed', true)
    expect(s.db.peerMail.getPeerMailMessage('msg_peer_relayed')).toBeDefined()
    holdSpy.mockImplementation((_m, o) => (o?.ownershipOnly ? null : { kind: 'prompt' }))
    const queued = await send(s, 'term_remote', 'Normal queued mail')
    expect(queued).toMatchObject({
      message: { id: expect.any(String) },
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'recipient_delivery_held' })
      ])
    })
    expect(mailCount(s, 'term_remote')).toBe(2)
  })
  it('Gaps 2 & 4: bounces unread queued mail once on stop, unexpected exit, or failed start without duplicating', () => {
    const s = harness.setup()
    const notify = (h: string, t: string) => s.runtime.notifyMessageArrived(h, t)
    const stopped = makeWorker(s, 'stopped worker')
    queueMail(s, stopped.id, 'Urgent redirect')
    s.db.workerStops.beginWorkerStop(stopped.id, s.runtime.getRuntimeId())
    s.db.workerStops.settleWorkerStop(stopped.id)
    continueAllUnreadWorkerMail(s.runtime, s.db)
    continueAllUnreadWorkerMail(s.runtime, s.db)
    const stopBounces = bouncesFor(s, 'Mail did not reach the stopped worker')
    expect(stopBounces).toHaveLength(1)
    expect(stopBounces[0]?.body).toContain('Urgent redirect')
    expect(stopBounces[0]?.body).toContain(`dispatch:${stopped.id}`)
    const exiting = makeWorker(s, 'crashed worker task')
    queueMail(s, exiting.id, 'Important guidance')
    const exitInfo = {
      fence: 'proc-1',
      from: 'term_worker',
      error: 'Process exited with code 1',
      options: { workerProcessExited: true },
      processExited: true,
      gone: { reason: 'exited' as const, cause: 'code 1', lastOutput: undefined }
    }
    observeWorkerEnd(
      s.db,
      s.runtime.getRuntimeId(),
      s.db.dispatches.getDispatchContextById(exiting.id)!,
      exitInfo,
      {
        getDb: () => s.db,
        isWaitingForMail: () => false,
        notify
      }
    )
    expect(bouncesFor(s, 'Mail did not reach the ended worker')).toHaveLength(1)
    const failedStart = makeWorker(s, 'failed start task', false)
    queueMail(s, failedStart.id, 'Early guidance')
    const failedWorker = s.db.workerDispatches.failWorkerStart(
      failedStart.id,
      'agent_readiness',
      'timed out'
    )
    reportFailedWorkerStart(s.db, failedWorker, notify)
    reportFailedWorkerStart(s.db, failedWorker, notify)
    const all = bouncesFor(s, 'Mail did not reach the ended worker')
    expect(all).toHaveLength(2)
    expect(all.some((m) => m.body.includes('Early guidance'))).toBe(true)
  })
  it('preserves earliest deadline, deduplicates/aborts in-flight reads, retries failed reads once, and resets consumed batches', async () => {
    vi.useFakeTimers()
    const s = harness.setup()
    const monitor = new StrandedWorkerMailMonitor(1000)
    const notify = (h: string, t: string) => s.runtime.notifyMessageArrived(h, t)
    const mk = (
      dispatchId: string,
      readHold: (db: typeof s.db, signal: AbortSignal) => Promise<{ description: string } | null>,
      messageId?: string
    ) => ({ getDb: () => s.db, dispatchId, readHold, notify, ...(messageId ? { messageId } : {}) })
    const d1 = makeWorker(s, 'starvation task')
    queueMail(s, d1.id, 'Initial held mail')
    const c1 = mk(d1.id, async () => ({ description: 'Held.' }))
    monitor.arm(c1)
    await tick(700)
    monitor.arm(c1)
    await tick(350)
    expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(1)
    const fenced = makeWorker(s, 'fenced disposal task')
    queueMail(s, fenced.id, 'Fenced mail')
    let resolveHold!: (v: { description: string }) => void
    let inFlightReads = 0
    let capturedSignal: AbortSignal | null = null
    const fencedCheck = mk(fenced.id, (_db, signal) => {
      inFlightReads += 1
      capturedSignal = signal
      return new Promise<{ description: string }>((r) => (resolveHold = r))
    })
    monitor.arm(fencedCheck)
    await tick(1000)
    for (let i = 0; i < 5; i += 1) {
      monitor.arm(fencedCheck)
      await tick(1000)
    }
    expect(inFlightReads).toBe(1)
    expect(capturedSignal!.aborted).toBe(false)
    monitor.dispose()
    expect(capturedSignal!.aborted).toBe(true)
    resolveHold({ description: 'Stale hold' })
    await Promise.resolve()
    await Promise.resolve()
    expect(hasBounce(s, 'Fenced mail')).toBe(false)
    const retried = makeWorker(s, 'retry hold task')
    queueMail(s, retried.id, 'Retried held mail')
    let attempts = 0
    monitor.arm(
      mk(retried.id, async () => {
        if (++attempts === 1) {
          throw new Error('transient hold read failure')
        }
        return { description: 'Still held after retry.' }
      })
    )
    await tick(1000)
    expect(attempts).toBe(1)
    expect(hasBounce(s, 'Retried held mail')).toBe(false)
    await tick(1000)
    expect(attempts).toBe(2)
    expect(hasBounce(s, 'Retried held mail')).toBe(true)
    const failing = makeWorker(s, 'always failing hold task')
    queueMail(s, failing.id, 'Always failing mail')
    let failAttempts = 0
    monitor.arm(
      mk(failing.id, async () => {
        failAttempts += 1
        throw new Error('persistent failure')
      })
    )
    await tick(5000)
    expect(failAttempts).toBe(2)
    expect(hasBounce(s, 'Always failing mail')).toBe(false)
    const batched = makeWorker(s, 'batch replacement task')
    const b1 = queueMail(s, batched.id, 'Batch 1 mail')
    monitor.arm(mk(batched.id, async () => ({ description: 'Held.' }), b1.id))
    await tick(900)
    s.db.inbox.markAsRead([b1.id], { kind: 'orca' })
    const b2 = queueMail(s, batched.id, 'Batch 2 fresh mail')
    monitor.arm(mk(batched.id, async () => ({ description: 'Held.' }), b2.id))
    await tick(150)
    expect(hasBounce(s, 'Batch 2 fresh mail')).toBe(false)
    await tick(900)
    expect(hasBounce(s, 'Batch 2 fresh mail')).toBe(true)
    monitor.dispose()
  })
  it('refuses unreadable group sends, rejects racing immediate sends, and uses indexed per-type SQLite seeks', async () => {
    const s = harness.setup()
    const unreadable = makeWorker(s, 'unreadable worker in run')
    const holdSpy = vi
      .spyOn(s.runtime, 'readTerminalMailHold')
      .mockImplementation((mailbox) =>
        mailbox === `dispatch:${unreadable.id}`
          ? { kind: 'not-read', terminal: 'term_w', reads: `run:${s.activeRunId}` }
          : null
      )
    await expectRefused(send(s, '@all', 'Broadcast'), 'recipient_unreachable')
    expect(mailCount(s, `dispatch:${unreadable.id}`)).toBe(0)
    const racing = makeWorker(s, 'racing immediate worker')
    holdSpy.mockReturnValue(null)
    vi.spyOn(s.runtime.parts.resume, 'readSleepingMailHold').mockImplementation(async () => {
      queueMicrotask(() =>
        queueMicrotask(() => s.db.dispatchCompletion.completeDispatch(racing.id))
      )
      return null
    })
    await expect(
      send(s, `dispatch:${racing.id}`, 'Late immediate', { delivery: 'immediate' })
    ).rejects.toMatchObject({ code: 'dispatch_inactive' })
    expect(mailCount(s, `dispatch:${racing.id}`)).toBe(0)
    const excludedOnly = makeWorker(s, 'excluded-only worker')
    const mixed = makeWorker(s, 'mixed-types worker')
    queueMail(s, excludedOnly.id, 'Legacy excluded', 'status', 'legacy_direct')
    queueMail(s, excludedOnly.id, 'Heartbeat excluded', 'heartbeat')
    queueMail(s, mixed.id, 'Legacy before eligible', 'status', 'legacy_direct')
    const big = 'x'.repeat(20_000)
    const oldest = queueMail(s, mixed.id, 'Oldest handoff', 'handoff', 'current_delivery', big)
    queueMail(s, mixed.id, 'Audit excluded', 'question', 'audit_only')
    queueMail(s, mixed.id, 'Latest question', 'question', 'current_delivery', big)
    const preparedSql: string[] = []
    const origPrepare = s.db.db.prepare.bind(s.db.db)
    const prepareSpy = vi.spyOn(s.db.db, 'prepare').mockImplementation((sql: string) => {
      if (/\bFROM\s+messages\b/i.test(sql) && !/^EXPLAIN\b/i.test(sql)) {
        preparedSql.push(sql)
      }
      return origPrepare(sql)
    })
    const getUnreadSpy = vi.spyOn(s.db.inbox, 'getUnreadMessages')
    const notify = (h: string, t: string) => s.runtime.notifyMessageArrived(h, t)
    expect(listActiveDispatchesWithUnreadMail(s.db)).toEqual([
      { dispatchId: mixed.id, messageId: oldest.id }
    ])
    expect(bounceUnreadWorkerMail(s.db, mixed.id, 'worker was stopped', notify, 'stopped')).toBe(
      true
    )
    prepareSpy.mockRestore()
    expect(getUnreadSpy).not.toHaveBeenCalled()
    expect(bouncesFor(s, 'Mail did not reach the stopped worker')[0]?.body).toContain(
      '2 queued messages (latest: "Latest question")'
    )
    const inboxQueries = preparedSql.filter((sql) => /\bWHERE\b[\s\S]*\bto_handle\b/i.test(sql))
    expect(inboxQueries.length).toBeGreaterThanOrEqual(3)
    for (const sql of inboxQueries) {
      const details = origPrepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => (r && typeof r === 'object' && 'detail' in r ? String(r.detail) : ''))
        .join(' | ')
      expect(details).toContain('idx_messages_unread_current_inbox_type')
      expect(details).not.toContain('idx_inbox')
    }
  })
  it('warns and arms the stranded bounce for an answer a held worker has not taken, but not one a waiter took', async () => {
    vi.useFakeTimers()
    const s = harness.setup()
    const workerPane = 'tab_worker:11111111-1111-4111-8111-111111111111'
    const panes: Record<string, string> = {
      term_coord: harness.coordinatorPaneKey,
      term_worker: workerPane
    }
    vi.spyOn(s.runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
      (h) => panes[h] ?? null
    )
    vi.spyOn(s.runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation(
      (h) => panes[h] ?? null
    )
    const worker = createRootDispatch(
      s.db,
      s.db.tasks.createTask({ spec: 'devin worker', runId: s.activeRunId! }).id,
      'term_worker'
    )
    const workerMailbox = `dispatch:${worker.id}`
    vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((mailbox, o) =>
      !o?.ownershipOnly && mailbox === workerMailbox
        ? { kind: 'unverified', terminal: 'term_worker' }
        : null
    )
    const answer = async (question: string, wait?: (messageId: string) => Promise<unknown>) => {
      const ask = s.db.questions.createQuestion({
        runId: s.activeRunId!,
        dispatchId: worker.id,
        askerHandle: 'term_worker',
        question
      }).question
      const waiting = wait?.(ask.message_id)
      const reply = await harness.call(
        'orchestration.reply',
        { from: 'term_coord', id: ask.message_id, body: 'Yes' },
        s.ctx
      )
      expect(await waiting).not.toBe('timed_out')
      return reply
    }
    const held = expect.objectContaining({ code: 'recipient_delivery_held' })
    const stranded = () => bouncesFor(s, 'Queued mail has not reached the worker')

    const askWaiter = await answer('Ready?', (id) =>
      s.runtime.waitForMessage(`question:${worker.id}:${id}`, {
        timeoutMs: 60_000,
        questionDispatchId: worker.id
      })
    )
    const checkWaiter = await answer('Format?', () =>
      s.runtime.waitForMessage(workerMailbox, { timeoutMs: 60_000 })
    )
    expect(askWaiter).not.toMatchObject({ warnings: expect.arrayContaining([held]) })
    expect(checkWaiter).not.toMatchObject({ warnings: expect.arrayContaining([held]) })
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(stranded()).toHaveLength(0)
    s.db.inbox.markAsRead(
      s.db.inbox.getUnreadMessages(workerMailbox).map((m) => m.id),
      { kind: 'orca' }
    )

    expect(await answer('Ship?')).toMatchObject({
      warnings: [
        expect.objectContaining({ code: 'recipient_delivery_held', recipient: workerMailbox })
      ]
    })
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(stranded().some((m) => m.body.includes(worker.id))).toBe(true)
    disposeStrandedWorkerMailMonitor(s.runtime)
  })
})
