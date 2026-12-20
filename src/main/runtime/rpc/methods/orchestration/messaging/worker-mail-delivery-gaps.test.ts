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
import { armStrandedDispatchMailCheck } from './send-delivery-hold'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'
import { continueAllUnreadWorkerMail } from './settled-worker-follow-through'
import { workerAskNotices } from './worker-ask-notices'

const CHAT_ASSIGNEE = `orca_session_id:${HOST_TEST_SESSION}`

async function providerTurn(
  rig: QueuedMessageTestRig,
  id: string,
  state: 'running' | 'completed',
  outcome?: 'failure'
) {
  const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
  const fence = rig.host.deps.store.getConversation(HOST_TEST_SESSION)?.currentFence ?? 1
  const done =
    state === 'running'
      ? { state }
      : { state, completedAt: HOST_TEST_NOW, ...(outcome ? { outcome } : {}) }
  await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...done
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
    type: 'status' | 'heartbeat' | 'handoff' | 'question' = 'status',
    deliveryContract: 'current_delivery' | 'legacy_direct' | 'audit_only' = 'current_delivery',
    body = 'body'
  ) =>
    s.db.insertMessage({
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
  const mailCount = (s: Setup, handle: string) => s.db.getAllMessagesForHandle(handle).length
  const bouncesFor = (s: Setup, subject: string) =>
    s.db.getAllMessagesForHandle(`run:${s.activeRunId}`).filter((m) => m.subject === subject)
  const hasBounce = (
    s: Setup,
    needle: string,
    subject = 'Queued mail has not reached the worker'
  ) => bouncesFor(s, subject).some((m) => m.body.includes(needle))
  it('Gap 1: refuses not-read/unreachable targets, allows relayed peer replies, and queues transient holds', async () => {
    const s = harness.setup()
    const notRead = s.db.createDispatchContext({
      taskId: s.db.createTask({ spec: 'coord ctx' }).id,
      assigneeHandle: 'term_coord',
      assigneePaneKey: harness.coordinatorPaneKey,
      creator: { kind: 'system' },
      maxDepth: 5
    })
    vi.spyOn(s.runtime, 'getTerminalPaneKey').mockImplementation((h) =>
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
        { ...peer, messageId: id, ...(keep ? { keepLegacyAttachedRouting: true } : {}) },
        () => null
      )
    await expectRefused(deliverPeer('msg_peer_direct'), 'recipient_unreachable')
    expect(s.db.getPeerMailMessage('msg_peer_direct')).toBeUndefined()
    await deliverPeer('msg_peer_relayed', true)
    expect(s.db.getPeerMailMessage('msg_peer_relayed')).toBeDefined()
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
  it('Gap 3: refuses busy chat worker, succeeds idle, keeps queued mode, and monitors without currentWorkAtRest', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    setStructuredAgentSessionHost(rig.host)
    const s = harness.setup()
    const dispatch = createRootDispatch(s.db, s.db.createTask({ spec: 'chat' }).id, CHAT_ASSIGNEE)
    const to = `dispatch:${dispatch.id}`
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    const status = () => rig!.host.readStatusSummary(HOST_TEST_SESSION)
    await providerTurn(rig, working, 'running')
    await eventually(() => expect(status()?.status).toBe('working'))
    await expectRefused(
      send(s, to, 'Stop now', { delivery: 'immediate' }),
      'recipient_busy',
      'busy'
    )
    expect(mailCount(s, to)).toBe(0)
    await providerTurn(rig, working, 'completed', 'failure')
    await eventually(() => expect(status()?.turnOutcome).toBe('failure'))
    queueMail(s, dispatch.id, 'After ordinary failure')
    const workSpy = vi.spyOn(rig.host, 'currentWorkAtRest')
    vi.useFakeTimers()
    armStrandedDispatchMailCheck(s.runtime, s.db, to)
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(workSpy).not.toHaveBeenCalled()
    expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(0)
    disposeStrandedWorkerMailMonitor(s.runtime)
    vi.useRealTimers()
    expect(await send(s, to, 'Now idle', { delivery: 'immediate' })).toMatchObject({
      message: { id: expect.any(String) }
    })
    await providerTurn(rig, 'queued-turn', 'running')
    expect(await send(s, to, 'Normal follow-up')).toMatchObject({
      message: { id: expect.any(String) }
    })
    expect(mailCount(s, to)).toBe(3)
  })
  it('Gap 3: refuses busy/settled terminal workers and invalid immediate parameter combinations', async () => {
    const s = harness.setup()
    const dispatch = makeWorker(s, 'terminal task')
    const to = `dispatch:${dispatch.id}`
    vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((_m, o) =>
      o?.immediate ? { kind: 'busy' } : null
    )
    await expectRefused(send(s, to, 'Abort', { delivery: 'immediate' }), 'recipient_busy', 'busy')
    expect(mailCount(s, to)).toBe(0)
    s.db.completeDispatch(dispatch.id)
    await expect(send(s, to, 'Too late', { delivery: 'immediate' })).rejects.toMatchObject({
      code: 'dispatch_inactive'
    })
    const parse = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!.params!.parse
    const checkBad = (p: Record<string, unknown>, msg: string) =>
      expect(() =>
        parse({ to: 'dispatch:ctx_1', subject: 'x', delivery: 'immediate', ...p })
      ).toThrow(`--delivery immediate ${msg}`)
    checkBad({ interrupt: true }, 'cannot be combined with --interrupt.')
    checkBad({ to: 'run:run_1' }, 'requires --to dispatch:<id>.')
    checkBad({ type: 'worker_done', body: 'done' }, 'cannot be used with --type worker_done.')
  })
  it('Gaps 2 & 4: bounces unread queued mail once on stop, unexpected exit, or failed start without duplicating', () => {
    const s = harness.setup()
    const notify = (h: string, t: string) => s.runtime.notifyMessageArrived(h, t)
    const stopped = makeWorker(s, 'stopped worker')
    queueMail(s, stopped.id, 'Urgent redirect')
    s.db.beginWorkerStop(stopped.id, s.runtime.getRuntimeId())
    s.db.settleWorkerStop(stopped.id)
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
      s.db.getDispatchContextById(exiting.id)!,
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
    const failedWorker = s.db.failWorkerStart(failedStart.id, 'agent_readiness', 'timed out')
    reportFailedWorkerStart(s.db, failedWorker, notify)
    reportFailedWorkerStart(s.db, failedWorker, notify)
    const all = bouncesFor(s, 'Mail did not reach the ended worker')
    expect(all).toHaveLength(2)
    expect(all.some((m) => m.body.includes('Early guidance'))).toBe(true)
  })
  it('Gap 4: bounces once when held unread past threshold, stays silent once read, and re-arms on startup', async () => {
    vi.useFakeTimers()
    const s = harness.setup()
    const dispatch = makeWorker(s, 'held worker task')
    vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((_m, o) =>
      o?.ownershipOnly ? null : { kind: 'busy-program' }
    )
    const to = `dispatch:${dispatch.id}`
    await send(s, to, 'Held redirect')
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(1)
    await send(s, to, 'Second redirect')
    const unread = s.db.getUnreadMessages(to)
    expect(unread.some((m) => m.subject === 'Second redirect')).toBe(true)
    const ids = unread.map((m) => m.id)
    s.db.markAsRead(ids, { kind: 'orca' })
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(1)
    const restored = makeWorker(s, 'restored held worker')
    queueMail(s, restored.id, 'Pre-restart mail')
    continueAllUnreadWorkerMail(s.runtime, s.db)
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(hasBounce(s, 'Pre-restart mail')).toBe(true)
    disposeStrandedWorkerMailMonitor(s.runtime)
  })
  it('Gap 4: preserves earliest deadline, deduplicates/aborts in-flight reads, retries failed reads once, and resets consumed batches', async () => {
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
    s.db.markAsRead([b1.id], { kind: 'orca' })
    const b2 = queueMail(s, batched.id, 'Batch 2 fresh mail')
    monitor.arm(mk(batched.id, async () => ({ description: 'Held.' }), b2.id))
    await tick(150)
    expect(hasBounce(s, 'Batch 2 fresh mail')).toBe(false)
    await tick(900)
    expect(hasBounce(s, 'Batch 2 fresh mail')).toBe(true)
    monitor.dispose()
  })
  it('Gap 4: refuses unreadable group sends, rejects racing immediate sends, and uses indexed per-type SQLite seeks', async () => {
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
    vi.spyOn(s.runtime, 'readSleepingMailHold').mockImplementation(async () => {
      queueMicrotask(() => queueMicrotask(() => s.db.completeDispatch(racing.id)))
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
    const getUnreadSpy = vi.spyOn(s.db, 'getUnreadMessages')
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
  it('surfaces unverified delivery holds and arms stranded bounce for async ask replies (run and helper), direct reply, and ask notices, but not waiting ask or duplicates', async () => {
    vi.useFakeTimers()
    const s = harness.setup()
    const workerPane = 'tab_worker:11111111-1111-4111-8111-111111111111'
    const helperPane = 'tab_helper:22222222-2222-4222-8222-222222222222'
    const panes: Record<string, string> = {
      term_coord: harness.coordinatorPaneKey,
      term_worker: workerPane,
      term_helper: helperPane
    }
    vi.spyOn(s.runtime, 'getTerminalPaneKey').mockImplementation((h) => panes[h] ?? null)
    vi.spyOn(s.runtime, 'getLiveTerminalPaneKey').mockImplementation((h) => panes[h] ?? null)
    vi.spyOn(s.runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: false
    })
    const worker = createRootDispatch(
      s.db,
      s.db.createTask({ spec: 'devin worker', runId: s.activeRunId! }).id,
      'term_worker'
    )
    const workerMailbox = `dispatch:${worker.id}`
    const helper = createRootDispatch(
      s.db,
      s.db.createTask({ spec: 'devin helper', runId: s.activeRunId! }).id,
      'term_helper'
    )
    const helperMailbox = `dispatch:${helper.id}`
    const holdSpy = vi.spyOn(s.runtime, 'readTerminalMailHold').mockImplementation((mailbox, o) => {
      if (o?.ownershipOnly) {
        return null
      }
      if (mailbox === workerMailbox) {
        return { kind: 'unverified', terminal: 'term_worker' }
      }
      if (mailbox === helperMailbox) {
        return { kind: 'unverified', terminal: 'term_helper' }
      }
      return null
    })

    // 1. Async ask answered by Run coordinator (access.kind === 'run')
    const runAsk = s.db.createQuestion({
      runId: s.activeRunId!,
      dispatchId: worker.id,
      askerHandle: 'term_worker',
      question: 'Ship?'
    }).question
    const runReply = await harness.call(
      'orchestration.reply',
      { from: 'term_coord', id: runAsk.message_id, body: 'Yes' },
      s.ctx
    )
    expect(runReply).toMatchObject({
      warnings: [
        expect.objectContaining({
          code: 'recipient_delivery_held',
          recipient: workerMailbox
        })
      ]
    })

    // Duplicate replay stays silent (no recipient_delivery_held warning)
    const dupReply = await harness.call(
      'orchestration.reply',
      { from: 'term_coord', id: runAsk.message_id, body: 'Yes' },
      s.ctx
    )
    expect(dupReply).not.toMatchObject({
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'recipient_delivery_held' })
      ])
    })

    // Advance past bounce threshold: coordinator gets stranded-mail escalation
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(
      bouncesFor(s, 'Queued mail has not reached the worker').some((m) =>
        m.body.includes(worker.id)
      )
    ).toBe(true)

    // Clear unread mail and reset bounce assertions for subsequent scenarios
    s.db.markAsRead(
      s.db.getUnreadMessages(workerMailbox).map((m) => m.id),
      { kind: 'orca' }
    )
    const bouncesAfterRun = bouncesFor(s, 'Queued mail has not reached the worker').length

    // 2. Positive control: active ask --wait waiter takes the answer -> no warning, no bounce
    const waitAsk = s.db.createQuestion({
      runId: s.activeRunId!,
      dispatchId: worker.id,
      askerHandle: 'term_worker',
      question: 'Ready?'
    }).question
    const waitPromise = s.runtime.waitForMessage(`question:${worker.id}:${waitAsk.message_id}`, {
      timeoutMs: 60_000,
      questionDispatchId: worker.id
    })
    const waitReply = await harness.call(
      'orchestration.reply',
      { from: 'term_coord', id: waitAsk.message_id, body: 'Go' },
      s.ctx
    )
    expect(await waitPromise).not.toBe('timed_out')
    expect(waitReply).not.toMatchObject({
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'recipient_delivery_held' })
      ])
    })
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(bouncesFor(s, 'Queued mail has not reached the worker')).toHaveLength(bouncesAfterRun)
    s.db.markAsRead(
      s.db.getUnreadMessages(workerMailbox).map((m) => m.id),
      { kind: 'orca' }
    )

    // 3. Async ask answered by owning parent worker (access.kind === 'helper')
    const helperAsk = s.db.createQuestion({
      runId: s.activeRunId!,
      dispatchId: helper.id,
      askerHandle: 'term_helper',
      to: workerMailbox,
      question: 'Format?'
    }).question
    const helperReply = await harness.call(
      'orchestration.reply',
      { from: 'term_worker', id: helperAsk.message_id, body: 'Use JSON' },
      s.ctx
    )
    expect(helperReply).toMatchObject({
      warnings: [
        expect.objectContaining({
          code: 'recipient_delivery_held',
          recipient: helperMailbox
        })
      ]
    })
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(
      bouncesFor(s, 'Queued mail has not reached the worker').some((m) =>
        m.body.includes(helper.id)
      )
    ).toBe(true)
    s.db.markAsRead(
      s.db.getUnreadMessages(helperMailbox).map((m) => m.id),
      { kind: 'orca' }
    )

    // 4. Direct orchestration.reply to an unverified worker dispatch
    const fromWorker = s.db.insertMessage({
      from: workerMailbox,
      senderDispatchId: worker.id,
      to: `run:${s.activeRunId!}`,
      subject: 'Update',
      body: 'Halfway done',
      runId: s.activeRunId!
    })
    const directReply = await harness.call(
      'orchestration.reply',
      { from: 'term_coord', id: fromWorker.id, body: 'Keep going' },
      s.ctx
    )
    expect(directReply).toMatchObject({
      warnings: [
        expect.objectContaining({
          code: 'recipient_delivery_held',
          recipient: workerMailbox
        })
      ]
    })
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(bouncesFor(s, 'Queued mail has not reached the worker').length).toBeGreaterThan(
      bouncesAfterRun + 1
    )
    s.db.markAsRead(
      s.db.getUnreadMessages(workerMailbox).map((m) => m.id),
      { kind: 'orca' }
    )

    // 5. workerAskNotices arms stranded bounce when unanswered notice is queued without a waiter
    const bouncesBeforeNotice = bouncesFor(s, 'Queued mail has not reached the worker').length
    const noticeAsk = s.db.createQuestion({
      runId: s.activeRunId!,
      dispatchId: worker.id,
      askerHandle: 'term_worker',
      question: 'Any updates?'
    }).question
    const writeNotice = workerAskNotices(s.runtime, 'term_coord')
    expect(
      writeNotice({ messageId: noticeAsk.message_id, taker: 'term_coord', kind: 'worker-ask' })
    ).toBe('told')
    await Promise.resolve()
    await tick(STRANDED_WORKER_MAIL_BOUNCE_MS + 100)
    expect(bouncesFor(s, 'Queued mail has not reached the worker').length).toBe(
      bouncesBeforeNotice + 1
    )

    holdSpy.mockRestore()
    disposeStrandedWorkerMailMonitor(s.runtime)
  })
})
