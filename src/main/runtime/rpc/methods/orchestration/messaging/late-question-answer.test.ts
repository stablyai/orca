import { afterEach, expect, it, vi } from 'vitest'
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
import { ORCHESTRATION_ASK_METHODS } from './ask-methods'
import { AskParams } from '#shared/rpc-contract/orchestration/orchestration-params'
import { questionAnswerWaitHandle } from '../../../../orchestration/mailbox/questions/question-answer-delivery'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_LOCATION } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const chatHarness = createOrchestrationRpcHarness()
let chatRig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await chatRig?.dispose()
  chatRig = undefined
  chatHarness.cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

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
    answer: (body = ANSWER) =>
      fixture.call('orchestration.reply', { from: 'term_coord', id: questionId, body }),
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

it('continues a worker that started a helper with its unread answer, and hands the Run only helper mail', async () => {
  const { db, activeRunId, dispatchId, answer, finish } = await askingWorker()
  try {
    const { dispatch: helper } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_worker', paneKey: workerPaneKey },
      maxDepth: 5,
      taskSpec: 'Review the plan',
      taskRunId: activeRunId,
      startOptions: {}
    })
    expect(helper.creator_dispatch_id).toBe(dispatchId)
    db.messages.insertMessage({
      from: 'term_helper',
      to: `dispatch:${dispatchId}`,
      subject: 'Helper status',
      body: 'Halfway there.',
      runId: activeRunId,
      senderDispatchId: helper.id
    })
    await answer()
    await finish()

    await vi.waitFor(() => expect(getFollowUpDispatch(db, dispatchId)).toBeDefined())
    const followUp = getFollowUpDispatch(db, dispatchId)
    expect(db.inbox.getAllMessages(`dispatch:${followUp?.id}`).map(({ body }) => body)).toEqual([
      ANSWER
    ])
    const runMail = db.inbox.getAllMessages(`run:${activeRunId}`).map(({ body }) => body)
    expect(runMail).toContain('Halfway there.')
    expect(runMail).not.toContain(ANSWER)
  } finally {
    db.close()
  }
})

it.each(['working', 'reported', 'stopping', 'failed'] as const)(
  'takes a different second reply only while its worker can still read it: %s',
  async (state) => {
    const LATER = 'Use slot B.'
    const { db, runtime, dispatchId, questionId, answer, finish } = await askingWorker()
    const stored = () =>
      db.db.prepare('SELECT thread_id, reply_to FROM messages WHERE body = ?').all(LATER)
    try {
      await answer()
      if (state === 'reported') {
        // Read, so only the later reply can continue the worker.
        db.inbox.markAsRead(
          db.inbox.getUnreadMessages(`dispatch:${dispatchId}`).map((m) => m.id),
          { kind: 'orca' }
        )
        await finish()
      } else if (state === 'failed') {
        await finish('failed')
      } else if (state === 'stopping') {
        db.workerStops.beginWorkerStop(dispatchId, runtime.parts.host.getRuntimeId())
      }
      if (state === 'failed' || state === 'stopping') {
        await expect(answer(LATER)).rejects.toMatchObject({ code: 'answer_conflict' })
        expect(stored()).toEqual([])
        return
      }

      await answer(LATER)
      await answer(LATER)
      expect(stored()).toEqual([{ thread_id: questionId, reply_to: questionId }])
      expect(db.questions.getQuestion(questionId)?.answer_body).toBe(ANSWER)
      if (state === 'reported') {
        await vi.waitFor(() => expect(getFollowUpDispatch(db, dispatchId)).toBeDefined())
      }
      const reader = getFollowUpDispatch(db, dispatchId)?.id ?? dispatchId
      expect(db.inbox.getUnreadMessages(`dispatch:${reader}`).map(({ body }) => body)).toContain(
        LATER
      )
    } finally {
      db.close()
    }
  }
)

it('relays a later reply as mail without replacing the paired worker’s first answer', async () => {
  const { db, runtime, activeRunId, call } = createWorkerReleaseFixture()
  try {
    vi.spyOn(runtime.parts.orchestration, 'ensureOrchestrationFederationRelay').mockImplementation(
      () => {}
    )
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 3,
      taskRunId: activeRunId,
      taskSpec: 'Plan a deployment',
      startOptions: {},
      federation: {
        environmentId: 'env',
        environmentName: 'Lab',
        peerFingerprint: 'peer',
        protocolVersion: 2
      }
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    const { message } = db.questions.createQuestion({
      runId: activeRunId,
      dispatchId: dispatch.id,
      askerHandle: `dispatch:${dispatch.id}`,
      question: 'Which bucket?'
    })
    const reply = (body: string) =>
      call('orchestration.reply', { from: 'term_coord', id: message.id, body })
    await reply('Please wait.')
    await reply('Please wait.')
    const first = db.questions.getQuestion(message.id)
    // The hourly sweep removes delivered rows while the worker still runs.
    db.db
      .prepare(
        "DELETE FROM federation_relay_items WHERE dispatch_id = ? AND direction = 'to_worker'"
      )
      .run(dispatch.id)
    const unconfirmed = { message: { body: ANSWER, delivered_at: null } }
    expect(await reply(ANSWER)).toMatchObject(unconfirmed)
    expect(await reply(ANSWER)).toMatchObject({ ...unconfirmed, duplicate: true })
    const stored = db.inbox.getAllMessages(`dispatch:${dispatch.id}`)
    expect(stored.map((row) => row.delivered_at)).toEqual([expect.any(String), expect.any(String)])
    const queue = db.relayAcks.listPendingFederationRelay(dispatch.id, 'to_worker')
    expect(queue.map((item) => item.kind)).toEqual(['reply', 'control_message'])
    expect(JSON.parse(queue[0]!.payload)).toMatchObject({
      questionId: message.id,
      answerMessageId: first?.answer_message_id,
      body: 'Please wait.'
    })
    expect(JSON.parse(queue[1]!.payload)).toMatchObject({
      threadId: message.id,
      body: ANSWER,
      from: `run:${activeRunId}`,
      type: 'status'
    })
    expect(db.questions.getQuestion(message.id)?.answer_body).toBe('Please wait.')
  } finally {
    db.close()
  }
})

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

it('continues the worker as its coordinator when the unanswered notice is still unread', async () => {
  const { db, runtime, dispatchId, questionId, answer, finish } = await askingWorker()
  try {
    expect(
      workerAskNotices(
        runtime,
        'shell'
      )({ messageId: questionId, taker: 'shell', kind: 'worker-ask', takerStillReads: false })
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
    )({ messageId: questionId, taker: 'shell', kind: 'worker-ask', takerStillReads: false })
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
        db.workerStops.beginWorkerStop(lastDispatchId, runtime.parts.host.getRuntimeId())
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

async function askIsWaiting(runtime: OrcaRuntimeService, db: OrchestrationDb): Promise<void> {
  await vi.waitFor(() => {
    const id = db.db.prepare('SELECT message_id FROM question_threads').get()?.message_id
    const question = db.questions.getQuestion(String(id))
    expect(
      question &&
        runtime.parts.mail.hasMessageWaiterFor(questionAnswerWaitHandle(question), 'status')
    ).toBe(true)
  })
}

/** A worker that reported, is talked to again and asks. */
async function finishedWorkerAsking() {
  const fixture = createWorkerReleaseFixture()
  const { taskId, dispatchId } = await fixture.startWorker()
  await fixture.call('orchestration.send', {
    from: 'term_worker',
    subject: 'Completed',
    type: 'worker_done',
    payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
  })
  const { db, call } = fixture
  const ask = (timeoutMs: number, resume?: string) =>
    call('orchestration.ask', {
      from: 'term_worker',
      timeoutMs,
      ...(resume ? { resume } : { question: 'Which bucket?' })
    })
  const questionId = () =>
    String(db.db.prepare('SELECT message_id FROM question_threads').get()?.message_id)
  return {
    ...fixture,
    dispatchId,
    ask,
    questionId,
    answer: (body = ANSWER) =>
      call('orchestration.reply', { from: 'term_coord', id: questionId(), body }),
    /** The mailbox the worker reads, once nothing is left to continue it with. */
    settledMail: async () => {
      await vi.waitFor(() =>
        expect(db.dispatches.getDispatchContextById(dispatchId)?.follow_up_mail_at).toBeNull()
      )
      const followUp = getFollowUpDispatch(db, dispatchId)
      return {
        followUp,
        second: followUp && getFollowUpDispatch(db, followUp.id),
        unread: db.inbox
          .getUnreadMessages(`dispatch:${followUp?.id ?? dispatchId}`)
          .map(({ body }) => body)
      }
    }
  }
}

it('continues a finished worker with the answer that came after its ask stopped waiting', async () => {
  const { db, ask, answer, settledMail } = await finishedWorkerAsking()
  try {
    expect(await ask(20)).toMatchObject({ timedOut: true })
    await answer()
    await answer()

    const { followUp, second, unread } = await settledMail()
    expect(followUp).toBeDefined()
    expect(second).toBeUndefined()
    expect(unread).toEqual([ANSWER])
  } finally {
    db.close()
  }
})

it('gives the answer once, to the ask still waiting', async () => {
  const { db, runtime, ask, answer, settledMail } = await finishedWorkerAsking()
  try {
    const waiting = ask(5_000)
    await askIsWaiting(runtime, db)
    await answer()

    expect(await waiting).toMatchObject({ answer: ANSWER })
    // A restart finds nothing left to continue the worker with either.
    continueAllUnreadWorkerMail(runtime, db)
    expect(await settledMail()).toEqual({ followUp: undefined, second: undefined, unread: [] })
  } finally {
    db.close()
  }
})

it('continues the worker when its ask is cancelled just as the answer wakes it', async () => {
  const { db, runtime, questionId, answer, settledMail } = await finishedWorkerAsking()
  try {
    const cancel = new AbortController()
    const params = AskParams.parse({ from: 'term_worker', question: 'Which bucket?' })
    const asked = ORCHESTRATION_ASK_METHODS[0].handler(params, { runtime, signal: cancel.signal })
    await askIsWaiting(runtime, db)
    const notify = runtime.notifyMessageWaiters
    vi.spyOn(runtime, 'notifyMessageWaiters').mockImplementation((handle) => {
      const woken = notify(handle)
      cancel.abort()
      return woken
    })
    await answer()

    expect(await asked).toMatchObject({ messageId: questionId(), answer: null, cancelled: true })
    expect((await settledMail()).unread).toEqual([ANSWER])
  } finally {
    db.close()
  }
})

it('tells the coordinator when the late answer’s worker is one Orca did not start', async () => {
  const { db, activeRunId, dispatchId, ask, answer } = await finishedWorkerAsking()
  try {
    db.db.prepare('DELETE FROM worker_dispatches WHERE dispatch_id = ?').run(dispatchId)
    await ask(20)
    await answer()
    await vi.waitFor(() =>
      expect(
        db.inbox.getUnreadMessages(`run:${activeRunId}`).map(({ subject }) => subject)
      ).toContain('Mail did not reach the finished worker')
    )
  } finally {
    db.close()
  }
})

it.each(['before', 'after'] as const)(
  'gives an answer sent just %s the wait ends to the ask or to one follow-up, never to both',
  async (order) => {
    const { db, runtime, ask, answer, settledMail } = await finishedWorkerAsking()
    try {
      vi.useFakeTimers()
      // Both timers are due at the same moment and fire in the order they were set.
      const answerThen = () => setTimeout(() => void answer(), 40)
      if (order === 'before') {
        answerThen()
      }
      const asked = ask(40)
      await vi.advanceTimersByTimeAsync(0)
      if (order === 'after') {
        answerThen()
      }
      await vi.advanceTimersByTimeAsync(40)
      expect(await asked).toMatchObject(
        order === 'before' ? { answer: ANSWER } : { answer: null, timedOut: true }
      )
      vi.useRealTimers()

      continueAllUnreadWorkerMail(runtime, db)
      const { second, unread } = await settledMail()
      expect(unread).toEqual(order === 'before' ? [] : [ANSWER])
      expect(second).toBeUndefined()
    } finally {
      db.close()
    }
  }
)

it('starts nothing for an answer that `ask --resume` takes first', async () => {
  const { db, runtime, ask, answer, questionId, settledMail } = await finishedWorkerAsking()
  try {
    await ask(20)
    const claim = vi.spyOn(db.workerStarts, 'createStartingWorkerDispatch')
    const [, resumed] = await Promise.all([answer(), ask(5_000, questionId())])

    expect(resumed).toMatchObject({ answer: ANSWER })
    await vi.waitFor(() => expect(claim.mock.results.map(({ type }) => type)).toEqual(['throw']))
    continueAllUnreadWorkerMail(runtime, db)
    expect(await settledMail()).toEqual({ followUp: undefined, second: undefined, unread: [] })
    expect(
      db.db
        .prepare("SELECT 1 FROM messages WHERE subject = 'Mail did not reach the finished worker'")
        .get()
    ).toBeUndefined()
  } finally {
    db.close()
  }
})

it('starts one follow-up for two late answers sent together', async () => {
  const { db, ask, answer, settledMail } = await finishedWorkerAsking()
  try {
    await ask(20)
    await Promise.all([answer(), answer('Use slot B.')])

    await vi.waitFor(async () =>
      expect((await settledMail()).unread).toEqual([ANSWER, 'Use slot B.'])
    )
    const { followUp, second } = await settledMail()
    expect(followUp).toBeDefined()
    expect(second).toBeUndefined()
  } finally {
    db.close()
  }
})

const WORKER_CHAT = testOrcaSessionId('finished-worker')
const SENDER_CHAT = testOrcaSessionId('new-work-sender')
const chatCaller = (sessionId: typeof WORKER_CHAT): OrchestrationSessionCaller => ({
  sessionId,
  orcaSessionId: sessionId,
  address: `orca_session_id:${sessionId}`,
  terminalHandle: null,
  paneKey: null,
  workspaceId: HOST_TEST_LOCATION.workspaceId
})

/** A finished worker chat whose question went to the chat that gave it new work. */
async function chatAskedAnotherChat() {
  const rig = await createQueuedMessageTestRig({ sessionId: WORKER_CHAT })
  chatRig = rig
  setStructuredAgentSessionHost(rig.host)
  await rig.store.setSessionTabVisibility(WORKER_CHAT, true)
  const { db, runtime, ctx } = chatHarness.setup(false)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const run = db.runs.createRun({
    objective: 'Deploy',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ spec: 'Plan a deployment', runId: run.id })
  const worker = chatCaller(WORKER_CHAT)
  const dispatch = createRootDispatch(db, task.id, worker.address)
  db.dispatchCompletion.completeDispatch(dispatch.id)
  const { message } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: worker.address,
    question: 'Which bucket?',
    to: `orca_session_id:${SENDER_CHAT}`,
    outsideRun: true
  })
  return {
    db,
    rig,
    runtime,
    questionId: message.id,
    answer: () =>
      chatHarness.call(
        'orchestration.reply',
        { id: message.id, body: ANSWER },
        { ...ctx, orchestrationCaller: chatCaller(SENDER_CHAT) }
      ),
    resume: (timeoutMs: number) =>
      chatHarness.call(
        'orchestration.ask',
        { from: worker.address, resume: message.id, timeoutMs },
        { ...ctx, orchestrationCaller: worker }
      ),
    /** Runs a full delivery pass of the worker's own mailbox. */
    deliverAgain: () =>
      runtime.parts.mail.orchestrationStructuredMailboxPointerDelivery.deliverRestoredForHandle(
        worker.address
      ),
    handedOver: () =>
      rig.dispatch.mock.calls.filter((args) => JSON.stringify(args).includes(ANSWER)).length
  }
}

it('hands another chat’s late answer to the finished worker’s own chat once', async () => {
  const { db, rig, questionId, answer, deliverAgain, handedOver } = await chatAskedAnotherChat()
  await answer()
  // Orca worked out the answering chat itself, so its answer carries no mark.
  const answerId = db.questions.getQuestion(questionId)?.answer_message_id ?? ''
  expect(db.inbox.getMessageById(answerId)?.sender_unverified).toBe(0)
  await answer()
  await vi.waitFor(() => expect(handedOver()).toBe(1))
  await rig.settleAccepted(rig.dispatch.mock.calls[0]![0].clientMessageId, 'answer-item')
  await deliverAgain()
  expect(handedOver()).toBe(1)
})

it.each(['while', 'as'] as const)(
  'gives another chat’s answer only to an ask resumed %s it comes',
  async (when) => {
    const { db, runtime, answer, resume, deliverAgain, handedOver } = await chatAskedAnotherChat()
    const early = when === 'while' ? resume(5_000) : undefined
    if (early) {
      await askIsWaiting(runtime, db)
    }
    const [, resumed] = await Promise.all([answer(), early ?? resume(5_000)])
    expect(resumed).toMatchObject({ answer: ANSWER })
    await deliverAgain()
    expect(handedOver()).toBe(0)
  }
)

it('refuses another chat’s answer when the finished worker’s chat is gone', async () => {
  const { db, rig, questionId, answer } = await chatAskedAnotherChat()
  await rig.store.setSessionTabVisibility(WORKER_CHAT, false)
  await expect(answer()).rejects.toMatchObject({ code: 'session_caller_not_live' })
  expect(db.questions.getQuestion(questionId)?.status).toBe('pending')
})
