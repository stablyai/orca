import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { importFederatedControlMessage } from '../../../../orchestration/legacy-remote/federation-control-message'
import { observeWorker } from '../../../../orchestration/workers/turn-stops/worker-presence-report'
import { getFollowUpDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerPaneKey
} from '../worker/release/worker-release.test-fixture'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { reserveRemotePlacement } from '../../../../orchestration/db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import { continueAllUnreadWorkerMail } from './settled-worker-follow-through'
import { workerAskNotices } from './worker-ask-notices'

afterEach(() => vi.restoreAllMocks())

const ANSWER = 'Use the staging bucket.'

async function askingWorker() {
  const fixture = createWorkerReleaseFixture()
  const { taskId, dispatchId } = await fixture.startWorker()
  const asked = await fixture.call('orchestration.ask', {
    from: 'term_worker',
    question: 'Which bucket?',
    wait: false
  })
  const questionId =
    asked && typeof asked === 'object' && 'messageId' in asked ? String(asked.messageId) : ''
  return {
    ...fixture,
    dispatchId,
    questionId,
    answer: () =>
      fixture.call('orchestration.reply', { from: 'term_coord', id: questionId, body: ANSWER }),
    finish: (outcome: 'succeeded' | 'failed' = 'succeeded') =>
      fixture.call('orchestration.send', {
        from: 'term_worker',
        subject: 'Completed',
        type: 'worker_done',
        payload: JSON.stringify({ taskId, dispatchId, outcome })
      })
  }
}

it.each(['after', 'before'] as const)(
  'continues a finished terminal worker with the answer to its question replied %s its report',
  async (reply) => {
    const { db, dispatchId, answer, finish } = await askingWorker()
    try {
      if (reply === 'before') {
        await answer()
        await finish()
      } else {
        await finish()
        await answer()
      }

      await vi.waitFor(() => expect(getFollowUpDispatch(db, dispatchId)).toBeDefined())
      const followUp = getFollowUpDispatch(db, dispatchId)
      expect(
        followUp && db.inbox.getAllMessages(`dispatch:${followUp.id}`).map(({ body }) => body)
      ).toContain(ANSWER)

      // The same reply again is that answer, not new mail that marks the worker for another follow-up.
      await vi.waitFor(() =>
        expect(db.dispatches.getDispatchContextById(dispatchId)?.follow_up_mail_at).toBeNull()
      )
      await answer()
      expect(db.dispatches.getDispatchContextById(dispatchId)?.follow_up_mail_at).toBeNull()
      expect(
        db.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE body = ?').get(ANSWER)
      ).toEqual({ n: 1 })
    } finally {
      db.close()
    }
  }
)

it('hands the late answer to the follow-up already running instead of starting another', async () => {
  const { db, call, dispatchId, answer, finish } = await askingWorker()
  try {
    await finish()
    await call('orchestration.send', {
      from: 'term_coord',
      to: `dispatch:${dispatchId}`,
      subject: 'Next',
      body: 'Clean up the branch.'
    })
    const followUp = getFollowUpDispatch(db, dispatchId)
    await answer()

    await vi.waitFor(() =>
      expect(
        followUp && db.inbox.getAllMessages(`dispatch:${followUp.id}`).map(({ body }) => body)
      ).toContain(ANSWER)
    )
    expect(followUp && getFollowUpDispatch(db, followUp.id)).toBeUndefined()
  } finally {
    db.close()
  }
})

it('does not report a missing result when a worker reads a hold and waits again', async () => {
  const { db, call, dispatchId, questionId, answer, activeRunId } = await askingWorker()
  try {
    const to = `dispatch:${dispatchId}`
    const from = 'term_coord'
    const target = {
      kind: 'local' as const,
      dispatch: db.dispatches.getDispatchContextById(dispatchId)!
    }
    const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    const rest = (fence: string) =>
      observeWorker(
        db,
        target,
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: fence,
          rest: { from: 'term_worker', reason: 'finished', lastOutput: undefined }
        },
        deps
      )
    rest('asked')
    await call('orchestration.check', { terminal: from, run: activeRunId })
    await call('orchestration.send', { from, to, threadId: questionId, subject: 'Asking the user' })
    await call('orchestration.check', { terminal: 'term_worker' })
    observeWorker(db, target, { presence: 'working' }, deps)
    rest('waiting')
    expect(
      db.inbox.getAllMessages(`run:${activeRunId}`).filter((m) => m.type === 'escalation')
    ).toEqual([])

    await call('orchestration.send', { from, to, subject: 'Check the logs first' })
    expect(db.questions.awaitsAnswerToLatestQuestion(dispatchId)).toBe(false)
    await answer()
    expect(db.inbox.getAllMessages(to).map(({ body }) => body)).toContain(ANSWER)
  } finally {
    db.close()
  }
})

it('keeps a paired worker at rest after it reads a hold relayed by its coordinator', async () => {
  const { db: home, call, dispatchId, questionId, activeRunId, runtime } = await askingWorker()
  const db = new OrchestrationDb(':memory:')
  try {
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    await call('orchestration.check', { terminal: 'term_coord', run: activeRunId })
    home.db
      .prepare(`INSERT INTO federated_dispatches
      (dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version)
      VALUES (?, 'env', 'Paired', 'worker_peer', 3)`)
      .run(dispatchId)
    const attachment = db.remoteAttachments.createRemoteDispatchAttachment({
      runId: activeRunId,
      dispatchId,
      taskId: 'paired_task',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 3,
      runtimeEpoch: 'worker_epoch',
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_hash'
      }
    })
    db.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId,
      stage: 'input_accepted',
      state: 'ready'
    })
    const question = db.relayQueue.enqueueFederationRelay({
      dispatchId,
      direction: 'to_home',
      kind: 'question',
      payload: '{}',
      messageId: questionId,
      remoteQuestion: true
    })
    // Model a hold arriving in a later second without sleeping.
    db.db.exec("UPDATE remote_questions SET created_at = datetime('now', '-3 seconds')")
    const target = { kind: 'remote' as const, attachment }
    const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    const send = async (fence: string, threadId?: string) => {
      await call('orchestration.send', {
        from: 'term_coord',
        to: `dispatch:${dispatchId}`,
        threadId,
        subject: fence
      })
      const item = home.relayAcks.listPendingFederationRelay(dispatchId, 'to_worker').at(-1)!
      importFederatedControlMessage(db, {
        dispatchId,
        messageId: item.message_id,
        payload: item.payload
      })
      db.inbox.markAsRead([item.message_id], { kind: 'terminal', handle: 'term_worker' })
      observeWorker(db, target, { presence: 'working' }, deps)
      observeWorker(
        db,
        target,
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: fence,
          rest: {
            from: 'term_worker',
            reason: 'finished',
            lastOutput: undefined,
            turnStartedAfterSequence: question.sequence
          }
        },
        deps
      )
      return db.relayAcks.listPendingFederationRelay(dispatchId, 'to_home').map((m) => m.kind)
    }
    const held = await send('Asking the user', questionId)
    expect(db.questions.awaitsAnswerToLatestQuestion(dispatchId)).toBe(true)
    expect(held).toEqual(['question'])
    expect(await send('Check the logs first')).toEqual(['question', 'escalation'])
  } finally {
    db.close()
    home.close()
  }
})

it('continues the worker as its coordinator when the unanswered notice is still unread', async () => {
  const { db, runtime, dispatchId, questionId, answer, finish } = await askingWorker()
  try {
    expect(
      workerAskNotices(
        runtime,
        'shell'
      )({ messageId: questionId, taker: 'shell', kind: 'worker-ask' })
    ).toBe('told')
    await finish()
    await answer()

    await vi.waitFor(() => expect(getFollowUpDispatch(db, dispatchId)).toBeDefined())
    const followUp = getFollowUpDispatch(db, dispatchId)
    expect(
      followUp && db.inbox.getAllMessages(`dispatch:${followUp.id}`).map(({ body }) => body)
    ).toContain(ANSWER)
  } finally {
    db.close()
  }
})

it('does not continue the worker as its coordinator with an unverified plain reply from the Run', async () => {
  const fixture = createWorkerReleaseFixture()
  const { taskId, dispatchId } = await fixture.startWorker()
  const { db } = fixture
  try {
    const sent = await fixture.call('orchestration.send', {
      from: 'term_worker',
      to: `run:${fixture.activeRunId}`,
      subject: 'Blocked',
      body: 'The bucket is missing.',
      type: 'escalation',
      payload: JSON.stringify({ taskId, dispatchId })
    })
    const message = sent && typeof sent === 'object' && 'message' in sent ? sent.message : undefined
    const id = message && typeof message === 'object' && 'id' in message ? String(message.id) : ''
    await fixture.call('orchestration.reply', { id, body: ANSWER })
    await fixture.call('orchestration.send', {
      from: 'term_worker',
      subject: 'Completed',
      type: 'worker_done',
      payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
    })

    // The reply passed no Run-consumer check, so it stays kept for the coordinator instead of resuming the worker.
    await vi.waitFor(() =>
      expect(
        db.db
          .prepare('SELECT COUNT(*) AS n FROM messages WHERE subject = ?')
          .get('Mail did not reach the finished worker')
      ).toEqual({ n: 1 })
    )
    expect(getFollowUpDispatch(db, dispatchId)).toBeUndefined()
  } finally {
    db.close()
  }
})

it('does not continue the worker for the unanswered notice alone', async () => {
  const { db, runtime, dispatchId, questionId, finish } = await askingWorker()
  try {
    workerAskNotices(
      runtime,
      'shell'
    )({ messageId: questionId, taker: 'shell', kind: 'worker-ask' })
    await finish()

    const runMail = `run:${db.dispatches.getDispatchContextById(dispatchId)?.run_id}`
    // Settled either way: Orca tells the coordinator it did not continue, or a follow-up started.
    await vi.waitFor(
      () =>
        expect(
          getFollowUpDispatch(db, dispatchId) ??
            db.inbox.getAllMessages(runMail).find(({ type }) => type === 'escalation')
        ).toBeDefined(),
      { timeout: 5000 }
    )
    expect(getFollowUpDispatch(db, dispatchId)).toBeUndefined()
  } finally {
    db.close()
  }
})

it.each([
  ['a failed report', 'failed'],
  ['its Dispatch completed over the worker', 'completed'],
  ['no worker row', 'workerless']
] as const)('still refuses the answer to a question closed by %s', async (_, closure) => {
  const { db, dispatchId, answer, finish } = await askingWorker()
  try {
    if (closure === 'failed') {
      await finish('failed')
    } else if (closure === 'completed') {
      db.dispatchCompletion.completeDispatch(dispatchId)
    } else {
      await finish()
      db.db.prepare('DELETE FROM worker_dispatches WHERE dispatch_id = ?').run(dispatchId)
    }

    await expect(answer()).rejects.toMatchObject({ code: 'dispatch_inactive' })
    expect(getFollowUpDispatch(db, dispatchId)).toBeUndefined()
  } finally {
    db.close()
  }
})

it.each([
  ['its worker reported failure', 'failed'],
  ['its follow-up was stopped', 'stopped'],
  ['its Task has a newer attempt', 'retried'],
  ['its Task has a newer attempt on a paired server', 'retried on a server'],
  ['its Task gets a newer attempt while the follow-up is placed', 'retried while placing']
] as const)('keeps the answer without starting the worker when %s', async (_, change) => {
  const { db, runtime, call, activeRunId, dispatchId, answer, finish } = await askingWorker()
  const readyTask = () => {
    const taskId = db.dispatches.getDispatchContextById(dispatchId)?.task_id ?? ''
    db.taskStatus.updateTaskStatus(taskId, 'ready')
    return taskId
  }
  const retryTask = () => createRootDispatch(db, readyTask(), 'term_retry')
  try {
    let lastDispatchId = dispatchId
    if (change === 'failed') {
      await answer()
      await finish('failed')
    } else {
      await finish()
      if (change === 'stopped') {
        await call('orchestration.send', {
          from: 'term_coord',
          to: `dispatch:${dispatchId}`,
          subject: 'Next',
          body: 'Clean up the branch.'
        })
        lastDispatchId = getFollowUpDispatch(db, dispatchId)?.id ?? ''
        db.workerStops.beginWorkerStop(lastDispatchId, runtime.getRuntimeId())
        db.workerStops.settleWorkerStop(lastDispatchId)
      } else if (change === 'retried') {
        retryTask()
      } else if (change === 'retried on a server') {
        const link = openRemoteRunLink(db, activeRunId, {
          environmentId: 'env-1',
          name: 'worker-box',
          peerFingerprint: 'peer-fp',
          homePeerFingerprint: 'home-fp',
          pairingRevision: 1
        })
        reserveRemotePlacement(db, {
          link,
          taskId: readyTask(),
          requestKey: 'req-1',
          creator: { kind: 'system' }
        })
      } else {
        vi.mocked(runtime.parts.catalog.showManagedTerminalWorkspace).mockImplementationOnce(
          async () => {
            retryTask()
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace id.
            return { id: 'repo::worktree' } as never
          }
        )
      }
      await answer()
    }

    // Settled either way: Orca keeps the mail and tells the coordinator, or a follow-up started.
    await vi.waitFor(() =>
      expect(
        getFollowUpDispatch(db, lastDispatchId) ??
          db.db
            .prepare('SELECT id FROM messages WHERE subject = ?')
            .get('Mail did not reach the finished worker')
      ).toBeDefined()
    )
    expect(getFollowUpDispatch(db, lastDispatchId)).toBeUndefined()
    expect(
      db.inbox.getUnreadMessages(`dispatch:${dispatchId}`, ['status']).map(({ body }) => body)
    ).toContain(ANSWER)
  } finally {
    db.close()
  }
})

it('continues with the answer after a restart cut its follow-up before an agent was placed', async () => {
  const { db, runtime, activeRunId, dispatchId, questionId, finish } = await askingWorker()
  try {
    await finish()
    db.questions.answerQuestion({
      messageId: questionId,
      runId: activeRunId,
      body: ANSWER,
      consumerGeneration: db.runs.getRun(activeRunId)?.consumer_generation ?? 0
    })
    const { dispatch: cut } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 5,
      taskSpec: 'New messages',
      taskRunId: activeRunId,
      startOptions: {},
      runtimeEpoch: 'runtime-before-restart',
      followUpOf: dispatchId,
      takesMailOf: dispatchId,
      answersDispatch: dispatchId
    })
    continueAllUnreadWorkerMail(runtime, db)

    await vi.waitFor(() => expect(getFollowUpDispatch(db, cut.id)).toBeDefined())
    const followUp = getFollowUpDispatch(db, cut.id)
    expect(
      followUp && db.inbox.getAllMessages(`dispatch:${followUp.id}`).map(({ body }) => body)
    ).toContain(ANSWER)
  } finally {
    db.close()
  }
})

it('continues the worker as the older sender when the answering coordinator is no longer admitted', async () => {
  const fixture = createWorkerReleaseFixture()
  const { db, runtime, call } = fixture
  const parentPane = 'tab_parent:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const parentIncarnation = 'pty-parent:22222222-2222-4222-8222-222222222222'
  const pane = vi.mocked(runtime.parts.records.getTerminalPaneKey).getMockImplementation()
  const incarnation = vi
    .mocked(runtime.parts.records.getTerminalProcessIncarnation)
    .getMockImplementation()
  const authority = vi
    .mocked(runtime.parts.orchestration.getOrchestrationDispatchAuthority)
    .getMockImplementation()
  vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_parent' ? parentPane : (pane?.(handle) ?? null)
  )
  vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
    handle === 'term_parent' ? parentIncarnation : (incarnation?.(handle) ?? null)
  )
  vi.mocked(runtime.parts.orchestration.getOrchestrationDispatchAuthority).mockImplementation(
    (handle) =>
      handle === 'term_parent'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the authority fields worker start reads.
          ({
            terminalHandle: handle,
            paneKey: parentPane,
            processIncarnation: parentIncarnation,
            hostScope: { kind: 'local', hostId: 'local' }
          } as never)
        : (authority?.(handle) ?? null)
  )
  vi.mocked(runtime.parts.launches.createTerminal).mockResolvedValueOnce({
    handle: 'term_parent',
    worktreeId: 'repo::worktree',
    title: 'parent'
  })
  try {
    await fixture.startWorker()
    const started: unknown = await call('orchestration.workerStart', {
      spec: 'helper task',
      from: 'term_parent',
      agent: 'codex'
    })
    const dispatchId = isStartReceipt(started) ? started.dispatchId : ''
    const taskId = db.dispatches.getDispatchContextById(dispatchId)?.task_id
    await call('orchestration.send', {
      from: 'term_parent',
      to: `dispatch:${dispatchId}`,
      subject: 'Also',
      body: 'Check the logs too.'
    })
    const asked = await call('orchestration.ask', {
      from: 'term_worker',
      question: 'Which bucket?',
      wait: false
    })
    const questionId =
      asked && typeof asked === 'object' && 'messageId' in asked ? String(asked.messageId) : ''
    await call('orchestration.reply', { from: 'term_coord', id: questionId, body: ANSWER })
    // The coordinator's terminal is gone, so worker-start no longer admits it.
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_parent' ? parentPane : handle === 'term_worker' ? workerPaneKey : null
    )
    await call('orchestration.send', {
      from: 'term_worker',
      subject: 'Completed',
      type: 'worker_done',
      payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
    })

    await vi.waitFor(() => expect(getFollowUpDispatch(db, dispatchId)).toBeDefined())
    const followUp = getFollowUpDispatch(db, dispatchId)
    expect(
      followUp && db.inbox.getAllMessages(`dispatch:${followUp.id}`).map(({ body }) => body)
    ).toContain(ANSWER)
  } finally {
    db.close()
  }
})
