import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import {
  disposeStrandedWorkerMailMonitor,
  STRANDED_WORKER_MAIL_BOUNCE_MS
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { waitForQuestionAnswer } from '../../../../orchestration/mailbox/questions/question-answer-delivery'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { planWorkerFollowUp } from './worker-follow-up'

const harness = createOrchestrationRpcHarness()
let askAbort: AbortController | undefined
afterEach(() => {
  askAbort?.abort()
  askAbort = undefined
  vi.useRealTimers()
  harness.cleanup()
})

function pairedWorker(source: 'ask' | 'send') {
  const { runtime, db } = harness.setup(false)
  const wake = vi.spyOn(runtime.parts.mail, 'notifyMessageArrived')
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  const peerRun = {
    runId: 'run_0123456789ab',
    conversationId: 'peerconv_0123456789ab',
    label: 'Home'
  }
  const run = db.peerRuns.admitPeerRun({ peerFingerprint: 'home', peerRun })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    taskSpec: 'work',
    taskRunId: run.run_id,
    creator: { kind: 'system' },
    maxDepth: 3,
    startOptions: { agent: 'codex' },
    runtimeEpoch: runtime.parts.host.getRuntimeId()
  })
  const to = `dispatch:${dispatch.id}`
  const question =
    source === 'ask'
      ? db.questions.createQuestion({
          runId: run.run_id,
          dispatchId: dispatch.id,
          askerHandle: 'term_worker',
          question: 'Which color?'
        }).message
      : db.messages.insertMessage({
          from: 'term_worker',
          to: `run:${run.run_id}`,
          runId: run.run_id,
          type: 'question',
          subject: 'Which color?',
          senderDispatchId: dispatch.id
        })
  function ask(questionId: string, timeoutMs = 5_000) {
    askAbort = new AbortController()
    return waitForQuestionAnswer({
      runtime,
      questionId,
      readQuestion: () => db.questions.getQuestion(questionId),
      closedMessage: 'closed',
      timeoutMs,
      signal: askAbort.signal
    })
  }
  function sendFor(
    questionId: string,
    requestId = `question-notice:${questionId}`,
    body = 'Decide it yourself.'
  ) {
    return dispatcher.dispatch(
      {
        id: 'call',
        authToken: 'test',
        method: 'orchestration.send',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationPeerRun: peerRun,
        orchestrationRequestId: requestId,
        params: {
          to,
          type: 'status',
          subject: 'Re: Question',
          body,
          threadId: questionId
        }
      },
      {
        clientKind: 'runtime',
        pairedDeviceId: 'home-device',
        authenticatedCallerFingerprint: 'home'
      }
    )
  }
  function send(requestId = `question-notice:${question.id}`) {
    return sendFor(question.id, requestId)
  }
  function finish() {
    expect(
      db.workerReports.settleWorkerReport({
        dispatchId: dispatch.id,
        taskId: dispatch.task_id,
        outcome: 'succeeded',
        result: 'Done'
      })
    ).toMatchObject({ action: 'settled' })
  }
  return { runtime, db, dispatch, run, to, question, ask, send, sendFor, finish, wake }
}

it.each(['ask', 'send'] as const)(
  'ignores the late automatic notice for a settled worker’s %s',
  async (source) => {
    const { db, dispatch, run, to, send, finish, wake } = pairedWorker(source)
    finish()
    wake.mockClear()
    expect(await send()).toMatchObject({ ok: true, result: { expired: true } })
    expect(await send()).toMatchObject({
      ok: true,
      result: { expired: true, mutation: { replayed: true } }
    })
    expect(wake).not.toHaveBeenCalled()
    expect(db.inbox.getUnreadMessages(to)).toHaveLength(0)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.follow_up_mail_at).toBeNull()
    expect(db.tasks.listTasks({ runId: run.run_id })).toHaveLength(1)
  }
)

it('retires an accepted notice on settlement and replays its receipt without waking the worker', async () => {
  const { db, dispatch, run, to, send, finish, wake } = pairedWorker('ask')
  expect(await send()).toMatchObject({ ok: true })
  const unread = db.inbox.getUnreadMessages(to)
  expect(unread.map((message) => message.body)).toEqual(['Decide it yourself.'])
  const replay = {
    ok: true,
    result: { message: { id: unread[0]!.id }, mutation: { replayed: true } }
  }
  expect(wake).toHaveBeenCalledWith(to, 'status')
  finish()
  wake.mockClear()
  expect(await send()).toMatchObject(replay)
  expect(wake).not.toHaveBeenCalled()
  expect(db.inbox.getUnreadMessages(to)).toHaveLength(0)
  expect(db.inbox.getAllMessagesForHandle(to).map((message) => message.id)).toEqual([unread[0]!.id])
  expect(db.dispatches.getDispatchContextById(dispatch.id)?.follow_up_mail_at).toBeNull()
  expect(db.tasks.listTasks({ runId: run.run_id })).toHaveLength(1)
})

it.each(['active', 'settled'] as const)(
  'replays a failed wake only while the worker is active (%s)',
  async (state) => {
    const { db, to, send, finish, wake } = pairedWorker('ask')
    wake.mockImplementationOnce(() => {
      throw new Error('Interrupted after the notice was saved')
    })
    expect(await send()).toMatchObject({ ok: false })
    const notice = db.inbox.getUnreadMessages(to)[0]!
    if (state === 'settled') {
      finish()
    }
    wake.mockClear()
    expect(await send()).toMatchObject({
      ok: true,
      result: { message: { id: notice.id }, mutation: { replayed: true } }
    })
    expect(wake).toHaveBeenCalledTimes(state === 'active' ? 1 : 0)
    expect(db.inbox.getAllMessagesForHandle(to).map((message) => message.id)).toEqual([notice.id])
  }
)

it('keeps an intentional status in the same thread eligible to continue the worker', async () => {
  const { db, dispatch, to, send, finish } = pairedWorker('ask')
  expect(await send()).toMatchObject({ ok: true })
  const sendReceipt = z.object({
    ok: z.literal(true),
    result: z.object({ message: z.object({ id: z.string() }) })
  })
  const explicit = sendReceipt.parse(await send('fwd:coordinator-follow-up'))
  finish()
  expect(db.inbox.getUnreadMessages(to).map((message) => message.id)).toEqual([
    explicit.result.message.id
  ])
  expect(db.dispatches.getDispatchContextById(dispatch.id)?.follow_up_mail_at).toBeTruthy()
  expect(planWorkerFollowUp(db, dispatch.id, 'status')?.kind).toBe('start')
})

it('reports a notice still unread behind a held terminal to the coordinator', async () => {
  vi.useFakeTimers()
  const { runtime, db, dispatch, run, send } = pairedWorker('ask')
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  vi.spyOn(runtime.parts.mail, 'readTerminalMailHold').mockReturnValue({ kind: 'busy-program' })
  expect(await send()).toMatchObject({ ok: true })
  await vi.advanceTimersByTimeAsync(STRANDED_WORKER_MAIL_BOUNCE_MS)
  expect(db.inbox.getAllMessagesForHandle(`run:${run.run_id}`)).toContainEqual(
    expect.objectContaining({
      type: 'escalation',
      subject: 'Queued mail has not reached the worker'
    })
  )
  disposeStrandedWorkerMailMonitor(runtime)
})

it.each(['ask', 'send'] as const)(
  'files a nested coordinator’s notice where its check waits and retires it on settlement (%s)',
  async (source) => {
    const { runtime, db, dispatch, to, send, finish, wake } = pairedWorker(source)
    const paneKey = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? paneKey : null
    )
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey,
      processIncarnation: 'runtime_test:term_worker:1',
      worktreeId: 'repo::/workspace',
      setupState: 'not_applicable',
      effects: []
    })
    const nested = db.runs.createRun({
      objective: 'Nested',
      coordinatorHandle: 'term_worker',
      coordinatorPaneKey: paneKey
    })
    const mailbox = `run:${nested.id}`
    expect(await send()).toMatchObject({ ok: true })
    expect(db.inbox.getUnreadMessages(mailbox)).toMatchObject([
      { run_id: nested.id, body: 'Decide it yourself.' }
    ])
    expect(db.inbox.getAllMessagesForHandle(to)).toHaveLength(0)
    expect(wake).toHaveBeenCalledWith(mailbox, 'status')
    const ordinary = db.messages.insertMessage({
      from: 'term_helper',
      to: mailbox,
      subject: 'Helper update',
      runId: nested.id
    })
    finish()
    expect(db.inbox.getUnreadMessages(mailbox).map((message) => message.id)).toEqual([ordinary.id])
  }
)

it.each(['active', 'settled'] as const)(
  'wakes a waiting ask with the notice once only (%s worker)',
  async (state) => {
    const { db, dispatch, run, to, question, ask, sendFor, finish } = pairedWorker('ask')
    let questionId = question.id
    if (state === 'settled') {
      finish()
      questionId = db.questions.createQuestion({
        runId: run.run_id,
        dispatchId: dispatch.id,
        askerHandle: 'term_worker',
        question: 'Slot A or B?'
      }).message.id
    }
    const waiting = ask(questionId)
    await Promise.resolve()
    const first = await sendFor(questionId)
    expect(first).toMatchObject({ ok: true, result: { message: { body: 'Decide it yourself.' } } })
    expect(await waiting).toMatchObject({
      messageId: questionId,
      told: 'unanswered',
      notice: 'Decide it yourself.',
      timedOut: false
    })
    expect(db.questions.getQuestion(questionId)?.told).toBe('unanswered')
    expect(db.inbox.getUnreadMessages(to)).toHaveLength(0)
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.follow_up_mail_at).toBeNull()
    expect(db.tasks.listTasks({ runId: run.run_id })).toHaveLength(1)
    expect(await sendFor(questionId)).toMatchObject({
      ok: true,
      result: { mutation: { replayed: true } }
    })
    expect(
      db.inbox.getAllMessagesForHandle(to).filter((m) => m.body === 'Decide it yourself.')
    ).toHaveLength(1)
  }
)

it('replays a failed wake for a finished worker’s waiting ask and expires when no ask waits', async () => {
  const { runtime, db, dispatch, run, to, ask, sendFor, finish } = pairedWorker('ask')
  finish()
  const postReport = db.questions.createQuestion({
    runId: run.run_id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Slot A or B?'
  }).message
  const wakeAsk = vi.spyOn(runtime, 'notifyMessageWaiters').mockImplementationOnce(() => {
    throw new Error('Interrupted after the notice was saved')
  })
  const waiting = ask(postReport.id)
  await Promise.resolve()
  expect(await sendFor(postReport.id)).toMatchObject({ ok: false })
  wakeAsk.mockRestore()
  expect(await sendFor(postReport.id)).toMatchObject({
    ok: true,
    result: { mutation: { replayed: true } }
  })
  expect(await waiting).toMatchObject({
    messageId: postReport.id,
    told: 'unanswered',
    notice: 'Decide it yourself.',
    timedOut: false
  })

  // When no ask is waiting on a settled Dispatch, expire without leaving unread mail; a late answer still works.
  const timedOut = db.questions.createQuestion({
    runId: run.run_id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Slot C or D?'
  }).message
  expect(await sendFor(timedOut.id)).toMatchObject({ ok: true, result: { expired: true } })
  expect(db.inbox.getUnreadMessages(to)).toHaveLength(0)
  const answered = db.questions.answerQuestion({
    messageId: timedOut.id,
    runId: run.run_id,
    consumerGeneration: db.runs.getRun(run.run_id)!.consumer_generation,
    body: 'Slot D'
  })
  expect(answered.continuesWorker).toBe(true)
  expect(db.inbox.getUnreadMessages(to).map((m) => m.body)).toEqual(['Slot D'])
})

it('does not let a resumed ask consume ordinary threaded status mail as another notice', async () => {
  const { db, to, question, ask, sendFor } = pairedWorker('ask')
  const firstWait = ask(question.id)
  await Promise.resolve()
  expect(await sendFor(question.id)).toMatchObject({ ok: true })
  expect(await firstWait).toMatchObject({
    messageId: question.id,
    told: 'unanswered',
    notice: 'Decide it yourself.',
    timedOut: false
  })

  const resumed = ask(question.id, 80)
  await Promise.resolve()
  expect(await sendFor(question.id, 'fwd:coordinator-update', 'Still checking.')).toMatchObject({
    ok: true
  })
  expect(await resumed).toMatchObject({
    messageId: question.id,
    timedOut: true
  })
  expect(db.inbox.getUnreadMessages(to).map((m) => m.body)).toEqual(['Still checking.'])
})
