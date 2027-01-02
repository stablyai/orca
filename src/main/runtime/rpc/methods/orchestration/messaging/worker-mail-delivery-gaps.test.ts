import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getQuestionTaker } from '../../../../orchestration/db/messages/mail-taker'
import { MAILBOX_POINTER_ENTER_ATTEMPTED } from '../../../../orchestration/db/messages/mailbox-pointer-enter-state'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { handOverCoordinatorChatRuns } from '../../../../orchestration/db/runs/run-coordinator-handover'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { QueuedMessageTestRig } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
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
import { selectOrchestrationPointerBatch } from '../../../../orchestration/mailbox/terminal-pointer/mailbox-pointer-eligibility'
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
      runtimeEpoch: s.runtime.parts.host.getRuntimeId()
    })
    if (ready) {
      s.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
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
  it('keeps long mail that one check cannot show unread, in every mailbox', async () => {
    const { db, runtime, ctx } = harness.setup(false)
    const panes: Record<string, string> = {
      term_coord: harness.coordinatorPaneKey,
      term_worker: 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      term_peer: 'tab_peer:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    }
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation(
      (handle) => panes[handle] ?? null
    )
    const run = db.runs.createRun({
      objective: 'long reports',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: harness.coordinatorPaneKey
    })
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const worker = createRootDispatch(db, task.id, 'term_worker', panes.term_worker)
    const report = (count: number, to: string, runId?: string) => {
      for (let sent = 1; sent <= count; sent++) {
        const body = 'x'.repeat(10_000)
        db.messages.insertMessage({ from: 'term_x', to, subject: `${sent}`, body, runId })
      }
    }
    const read = (terminal: string) => harness.call('orchestration.check', { terminal }, ctx)
    const more = 'More mail is waiting: run check again.'

    report(3, `run:${run.id}`, run.id)
    report(2, 'term_coord')
    expect(await read('term_coord')).toMatchObject({ count: 2, next: more })
    // The last report and, beside it, the first of the coordinator's own mail.
    expect(await read('term_coord')).toMatchObject({ count: 2, next: more })
    expect(await read('term_coord')).toMatchObject({ count: 1 })

    // A batch that an older version left unfinished.
    report(3, `run:${run.id}`, run.id)
    const { id: runId, consumer_generation: consumerGeneration } = run
    const unfinished = db.runDeliveries.getOrCreateRunDelivery({ runId, consumerGeneration })
    db.db
      .prepare('UPDATE deliveries SET message_ids = ? WHERE id = ?')
      .run(
        JSON.stringify(db.inbox.getUnreadMessages(`run:${run.id}`).map(({ id }) => id)),
        unfinished!.delivery.id
      )
    expect(await read('term_coord')).toMatchObject({ count: 2, replayed: true, next: more })
    expect(await read('term_coord')).toMatchObject({ count: 1, replayed: false })

    report(3, `dispatch:${worker.id}`, run.id)
    report(3, 'term_peer')
    for (const terminal of ['term_worker', 'term_peer']) {
      expect(await read(terminal)).toMatchObject({ count: 2, next: more })
      const last = await read(terminal)
      expect(last).toMatchObject({ count: 1 })
      expect(last).not.toHaveProperty('next')
    }
  })

  it('announces mail a full check held back once more, though it was announced before', async () => {
    const { db, runtime, ctx } = harness.setup(false)
    const panes: Record<string, string> = {
      term_coord: harness.coordinatorPaneKey,
      term_worker: 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      term_peer: 'tab_peer:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    }
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation(
      (handle) => panes[handle] ?? null
    )
    const run = db.runs.createRun({
      objective: 'long reports',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: harness.coordinatorPaneKey
    })
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const worker = createRootDispatch(db, task.id, 'term_worker', panes.term_worker)
    const body = 'x'.repeat(15_000)
    const announce = (mailboxHandle: string) => {
      const { messages } = selectOrchestrationPointerBatch({
        db,
        mailboxHandle,
        waiters: undefined,
        reservedTypes: undefined
      })
      const ids = messages.map(({ id }) => id)
      db.inbox.markAsDelivered(ids, mailboxHandle)
      return messages.map(({ subject }) => subject)
    }
    const read = (terminal: string) => harness.call('orchestration.check', { terminal }, ctx)

    for (const [mailbox, terminal, runId] of [
      [`run:${run.id}`, 'term_coord', run.id],
      [`dispatch:${worker.id}`, 'term_worker', run.id],
      ['term_peer', 'term_peer', undefined]
    ] as const) {
      for (const subject of ['first', 'second', 'in a card']) {
        db.messages.insertMessage({ from: 'term_x', to: mailbox, subject, body, runId })
      }
      expect(announce(mailbox)).toEqual(['first', 'second', 'in a card'])
      const card = db.inbox.getUnreadMessages(mailbox).at(-1)!
      db.structuredMailSends.reserveStructuredMailSend({
        mailbox_handle: mailbox,
        message_id: card.id,
        session_id: 'session',
        operation_id: 'operation',
        minted_at_ms: 1
      })
      // No check took anything yet, so nothing is announced again.
      expect(announce(mailbox)).toEqual([])
      expect(await read(terminal)).toMatchObject({ messages: [{ subject: 'first' }] })
      expect([announce(mailbox), announce(mailbox)]).toEqual([['second'], []])
      expect(await read(terminal)).toMatchObject({ messages: [{ subject: 'second' }] })
      expect(announce(mailbox)).toEqual([])
    }

    // The coordinator's own mail that its Run's mail left no room for.
    db.messages.insertMessage({ from: 'term_x', to: 'term_coord', subject: 'own', body })
    expect(announce('term_coord')).toEqual(['own'])
    db.structuredMailSends.releaseStructuredMailSend(
      db.structuredMailSends.getStructuredMailSends(`run:${run.id}`)[0]!
    )
    expect(await read('term_coord')).toMatchObject({ messages: [{ subject: 'in a card' }] })
    expect([announce('term_coord'), announce('term_coord')]).toEqual([['own'], []])
  })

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
      .spyOn(s.runtime.parts.mail, 'readTerminalMailHold')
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
    const notify = (h: string, t: string) => s.runtime.parts.mail.notifyMessageArrived(h, t)
    const stopped = makeWorker(s, 'stopped worker')
    queueMail(s, stopped.id, 'Urgent redirect')
    s.db.workerStops.beginWorkerStop(stopped.id, s.runtime.parts.host.getRuntimeId())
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
      s.runtime.parts.host.getRuntimeId(),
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
    const notify = (h: string, t: string) => s.runtime.parts.mail.notifyMessageArrived(h, t)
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
      .spyOn(s.runtime.parts.mail, 'readTerminalMailHold')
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
    const notify = (h: string, t: string) => s.runtime.parts.mail.notifyMessageArrived(h, t)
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
    vi.spyOn(s.runtime.parts.mail, 'readTerminalMailHold').mockImplementation((mailbox, o) =>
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

describe('unanswered worker question reminders', () => {
  const harness = createOrchestrationRpcHarness()
  const coordinator = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
  const nextChat = testOrcaSessionId('44444444-4444-4444-8444-444444444444')

  beforeEach(() => {
    vi.stubEnv('ORCA_QUESTION_REMINDER_MINUTES', '10')
  })

  afterEach(() => {
    harness.cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  function askWorkerQuestion(db: OrchestrationDb, runId: string): string {
    const task = db.tasks.createTask({ runId, spec: 'Ship' })
    const { message } = db.questions.createQuestion({
      runId,
      dispatchId: createRootDispatch(db, task.id, 'term_worker').id,
      askerHandle: 'term_worker',
      question: 'Ship?'
    })
    return message.id
  }

  function watchTerminalQuestions(db: OrchestrationDb, paneKey: string) {
    const { reconciler, stop } = startRestingQuestionReconciler(db, async () => () => 'held', {
      terminal: () => ({
        ptyId: 'pty_coord',
        paneKeys: [paneKey],
        working: true,
        succeeded: false,
        takesInput: true,
        asking: false,
        awaitsPerson: false
      })
    })
    onTestFinished(stop)
    return reconciler
  }

  it('keeps a terminal pointer from triggering a reminder before the worker question is read', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { db, activeRunId: runId = '' } = harness.setup()
    const reconciler = watchTerminalQuestions(db, harness.coordinatorPaneKey)
    const id = askWorkerQuestion(db, runId)
    const unread = () => db.runDeliveries.getUnreadRunMailbox(runId)
    const taker = { kind: 'terminal', handle: 'term_coord' } as const
    const target = { ptyId: 'pty_coord', processIncarnation: 'coord' }
    const pointers = db.mailboxPointers
    pointers.stageMailboxPointerEnter([id], target)
    pointers.markMailboxPointerWriteAttempted([id], target)
    pointers.markMailboxPointerEnterAttempted([id], target)
    pointers.settleMailboxPointerEnter([id], target, [MAILBOX_POINTER_ENTER_ATTEMPTED], {
      taker,
      inTurn: true
    })
    expect(getQuestionTaker(db, id)).toBe('terminal:term_coord')
    await vi.advanceTimersByTimeAsync(900_000)
    await reconciler.settled()
    expect(unread()).toMatchObject([{ id }])

    db.inbox.markAsRead([id], taker)
    await vi.advanceTimersByTimeAsync(599_999)
    await reconciler.settled()
    expect(unread()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await reconciler.settled()
    expect(unread()).toMatchObject([{ thread_id: id }])
  })

  it('recovers an overdue ask once across restart and withdraws its unread reminder on answer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const dir = mkdtempSync(join(tmpdir(), 'orca-worker-ask-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const { db, activeRunId: runId = '' } = harness.setup(true, null, join(dir, 'run.db'))
    const id = askWorkerQuestion(db, runId)
    const taker = { kind: 'terminal', handle: 'term_coord' } as const
    db.inbox.markAsRead([id], taker)
    vi.setSystemTime(Date.now() + 600_000)
    const reopened = harness.reopenDatabase()
    const reconciler = watchTerminalQuestions(reopened, harness.coordinatorPaneKey)
    await reconciler.settled()
    const unread = () => reopened.runDeliveries.getUnreadRunMailbox(runId)
    expect(unread()).toMatchObject([{ thread_id: id }])
    const consumerGeneration = reopened.runs.getRun(runId)!.consumer_generation
    reopened.runDeliveries.takeRunDelivery({ runId, consumerGeneration, taker })
    reconciler.decideAll()
    await reconciler.settled()
    expect(unread()).toEqual([])

    vi.setSystemTime(Date.now() + 600_000)
    reconciler.decideAll()
    await reconciler.settled()
    expect(unread()).toMatchObject([{ thread_id: id }])
    reopened.questions.answerQuestion({ runId, messageId: id, body: 'Yes', consumerGeneration })
    expect(unread()).toEqual([])
    expect(reopened.questions.getQuestion(id)?.answer_body).toBe('Yes')
  })

  function setupChatQuestion() {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { db } = harness.setup(false)
    const run = db.runs.createRun({
      objective: 'Review',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordinator
    })
    const { reconciler, stop } = startRestingQuestionReconciler(db, async () => () => 'held', {
      chatRunning: async () => true,
      chatReceiving: () => coordinator
    })
    onTestFinished(stop)
    async function take(id: string) {
      db.inbox.markAsRead([id], { kind: 'session', sessionId: coordinator })
      await Promise.resolve()
      await reconciler.settled()
    }
    return { db, run, id: askWorkerQuestion(db, run.id), take, reconciler }
  }

  it('does not send a second reminder on the same mailbox read when the first is overdue', async () => {
    const { db, run, id, take, reconciler } = setupChatQuestion()
    const unread = () => db.runDeliveries.getUnreadRunMailbox(run.id)
    await take(id)
    await vi.advanceTimersByTimeAsync(600_000)
    await reconciler.settled()
    expect(unread()).toMatchObject([{ thread_id: id }])
    const first = unread()[0]!.id

    await vi.advanceTimersByTimeAsync(900_000)
    await reconciler.settled()
    expect(unread()).toMatchObject([{ id: first }])
    await take(first)
    expect(unread()).toEqual([])

    await vi.advanceTimersByTimeAsync(599_999)
    await reconciler.settled()
    expect(unread()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await reconciler.settled()
    expect(unread()).toMatchObject([{ thread_id: id }])
    expect(unread()[0]!.id).not.toBe(first)
  })

  it('withdraws a pending reminder when a different chat takes over the Run', async () => {
    const { db, run, id, take, reconciler } = setupChatQuestion()
    await take(id)
    vi.setSystemTime(Date.now() + 600_000)
    reconciler.decideAll()
    await reconciler.settled()
    expect(db.runDeliveries.getUnreadRunMailbox(run.id)).toMatchObject([{ thread_id: id }])
    handOverCoordinatorChatRuns(db, coordinator, nextChat)
    expect(db.runDeliveries.getUnreadRunMailbox(run.id)).toEqual([])
  })
})
