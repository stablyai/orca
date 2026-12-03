import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../dispatcher'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { workerAskNotices } from '../methods/orchestration/messaging/worker-ask-notices'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'

const PANES = {
  term_worker: 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  term_other: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  term_wrong_coord: 'tab_wrong:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
}

describe('limited questions preserve ownership and atomic answer delivery', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })

  function setup() {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Missing test Run')
    }
    const panes = new Map<string, string>([
      ['term_coord', harness.coordinatorPaneKey],
      ...Object.entries(PANES)
    ])
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) => panes.get(handle) ?? null)
    const createWorker = (handle: 'term_worker' | 'term_other') => {
      const task = db.createTask({ spec: `Questions for ${handle}` })
      const created = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: task.id,
        startOptions: {},
        runtimeEpoch: runtime.getRuntimeId()
      })
      const binding = {
        taskId: task.id,
        dispatchId: created.dispatch.id,
        runId: activeRunId,
        terminalHandle: handle,
        paneKey: PANES[handle],
        processIncarnation: `runtime_test:${handle}:1`,
        runtimeEpoch: runtime.getRuntimeId()
      }
      db.prepareStartingWorkerAuthority({
        dispatchId: binding.dispatchId,
        handle,
        paneKey: binding.paneKey,
        processIncarnation: binding.processIncarnation,
        worktreeId: 'repo::workers',
        effects: [],
        setupState: 'not_applicable',
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        terminalOwnership: 'created'
      })
      db.markWorkerDispatchReady(binding.dispatchId)
      const endpoint = createWorkerLifecycleEndpoint(runtime, binding, {
        assertAuthenticated() {},
        assertActive() {}
      })
      const ask = (requestId = 'ask-1', question = 'Which branch should I use?') =>
        endpoint.handle(
          { type: 'request', id: requestId, operation: 'ask', requestId, question },
          new AbortController().signal
        )
      const resume = (
        questionId: string,
        requestId = 'resume-1',
        waitMs = 0,
        signal = new AbortController().signal
      ) =>
        endpoint.handle(
          {
            type: 'request',
            id: requestId,
            operation: 'ask_resume',
            requestId,
            questionId,
            waitMs
          },
          signal
        )
      const receipt = (requestId: string) =>
        endpoint.handle(
          { type: 'request', id: `receipt-${requestId}`, operation: 'receipt', requestId },
          new AbortController().signal
        )
      return { binding, endpoint, ask, resume, receipt }
    }
    const worker = createWorker('term_worker')
    const owner = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    const reply = (
      questionId: string,
      body = 'Use main.',
      requestId = 'reply-1',
      from = 'term_coord'
    ) =>
      owner.dispatch({
        id: requestId,
        authToken: 'test-token',
        method: 'orchestration.reply',
        params: { id: questionId, body, from, run: activeRunId },
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: requestId
      })
    return {
      db,
      runtime,
      worker,
      createWorker,
      reply,
      receipts: (requestId: string) =>
        db.db
          .prepare('SELECT state, receipt FROM mutation_receipts WHERE request_id = ?')
          .all(requestId),
      questions: () => db.db.prepare('SELECT message_id FROM question_threads').all(),
      answers: (questionId: string) =>
        db.db
          .prepare(
            'SELECT id, body, read, delivered_at FROM messages WHERE reply_to = ? ORDER BY sequence'
          )
          .all(questionId)
    }
  }

  async function ask(worker: ReturnType<typeof setup>['worker']) {
    const response = await worker.ask()
    expect(response).toMatchObject({
      ok: true,
      operation: 'ask',
      requestId: 'ask-1',
      pending: true,
      answer: null,
      timedOut: false,
      cancelled: false
    })
    if (typeof response.questionId !== 'string') {
      throw new Error('Missing question identity')
    }
    return response.questionId
  }

  function observeWait(runtime: ReturnType<typeof setup>['runtime']) {
    const entered = Promise.withResolvers<void>()
    const wait = runtime.waitForMessage.bind(runtime)
    vi.spyOn(runtime, 'waitForMessage').mockImplementation((...args) => {
      const pending = wait(...args)
      entered.resolve()
      return pending
    })
    return entered.promise
  }

  it('creates one correlated question in its own Run and replays only the same input', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    expect(f.db.getQuestion(questionId)).toMatchObject({
      message_id: questionId,
      run_id: f.worker.binding.runId,
      dispatch_id: f.worker.binding.dispatchId,
      status: 'pending',
      answer_message_id: null
    })
    expect(f.db.getMessageById(questionId)).toMatchObject({
      from_handle: `dispatch:${f.worker.binding.dispatchId}`,
      to_handle: `run:${f.worker.binding.runId}`,
      type: 'question',
      thread_id: questionId,
      body: 'Which branch should I use?'
    })
    expect(await f.worker.ask()).toMatchObject({
      ok: true,
      questionId,
      threadId: questionId,
      pending: true,
      replayed: true
    })
    expect(await f.worker.ask('ask-1', 'A different question')).toMatchObject({
      ok: false,
      code: 'request_mismatch'
    })
    expect(f.questions()).toEqual([{ message_id: questionId }])
    expect(f.receipts('ask-1')).toEqual([{ state: 'completed', receipt: expect.any(String) }])
    expect(f.db.getTask(f.worker.binding.taskId)?.status).toBe('dispatched')
  })

  it('rejects another Run coordinator through the existing reply RPC without answering or reading', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    f.db.createRun({
      objective: 'Unrelated Run',
      coordinatorHandle: 'term_wrong_coord',
      coordinatorPaneKey: PANES.term_wrong_coord
    })
    expect(
      await f.reply(questionId, 'Unauthorized answer', 'wrong-reply', 'term_wrong_coord')
    ).toMatchObject({
      ok: false,
      error: { code: 'consumer_fenced' }
    })
    expect(f.db.getQuestion(questionId)).toMatchObject({
      status: 'pending',
      answer_message_id: null
    })
    expect(f.db.getMessageById(questionId)?.read).toBe(0)
    expect(f.answers(questionId)).toEqual([])
    expect(f.receipts('wrong-reply')).toEqual([])
  })

  it('resumes only its own dispatch question even when the other question belongs to the same Run', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    const other = f.createWorker('term_other')
    const otherQuestionId = await ask(other)
    expect(await f.reply(questionId)).toMatchObject({ ok: true })
    const before = f.answers(questionId)
    expect(await other.resume(questionId, 'cross-dispatch')).toMatchObject({
      ok: false,
      code: 'forbidden'
    })
    expect(f.answers(questionId)).toEqual(before)
    expect(before).toEqual([
      { id: expect.any(String), body: 'Use main.', read: 0, delivered_at: null }
    ])
    expect(f.db.getQuestion(otherQuestionId)).toMatchObject({
      status: 'pending',
      answer_message_id: null
    })
    expect(f.receipts('cross-dispatch')).toEqual([])
  })

  it('keeps one answer across duplicate replies and recovers its consumed response from the same receipt', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    expect(await f.reply(questionId)).toMatchObject({ ok: true, result: { duplicate: false } })
    const answer = f.db.getQuestion(questionId)?.answer_message_id
    if (!answer) {
      throw new Error('Missing answer identity')
    }
    expect(await f.reply(questionId, 'Use main.', 'reply-duplicate')).toMatchObject({
      ok: true,
      result: { duplicate: true }
    })
    expect(await f.reply(questionId, 'Use a different branch.', 'reply-conflict')).toMatchObject({
      ok: false,
      error: { code: 'answer_conflict' }
    })
    // The worker loses this response after the host has durably consumed the answer.
    expect(await f.worker.resume(questionId)).toMatchObject({
      ok: true,
      operation: 'ask_resume',
      questionId,
      threadId: questionId,
      answer: 'Use main.',
      answerMessageId: answer,
      pending: false,
      timedOut: false
    })
    const committed = f.answers(questionId)
    expect(committed).toEqual([
      { id: answer, body: 'Use main.', read: 1, delivered_at: expect.any(String) }
    ])
    expect(await f.worker.receipt('resume-1')).toMatchObject({
      ok: true,
      state: 'completed',
      operation: 'ask_resume',
      questionId,
      answer: 'Use main.',
      answerMessageId: answer,
      pending: false
    })
    expect(await f.worker.resume(questionId)).toMatchObject({
      ok: true,
      answer: 'Use main.',
      answerMessageId: answer,
      replayed: true
    })
    expect(f.answers(questionId)).toEqual(committed)
    expect(f.receipts('resume-1')).toEqual([{ state: 'completed', receipt: expect.any(String) }])
    expect(f.db.getTask(f.worker.binding.taskId)?.status).toBe('dispatched')
  })

  it('rolls back answer consumption when the durable receipt write fails after marking it read', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    expect(await f.reply(questionId)).toMatchObject({ ok: true })
    const before = f.answers(questionId)
    const record = f.db.completeMutationReceipt.bind(f.db)
    let bothWritesObserved = false
    const injected = vi.spyOn(f.db, 'completeMutationReceipt').mockImplementation((...args) => {
      const result = record(...args)
      if (f.db.getMessageById(f.db.getQuestion(questionId)?.answer_message_id ?? '')?.read === 1) {
        bothWritesObserved = JSON.stringify(f.receipts('resume-1')).includes('Use main.')
        throw new Error('Injected failure after answer and receipt writes')
      }
      return result
    })
    expect(await f.worker.resume(questionId)).toMatchObject({
      ok: false,
      code: 'runtime_error'
    })
    expect(injected).toHaveBeenCalled()
    expect(bothWritesObserved).toBe(true)
    expect(f.answers(questionId)).toEqual(before)
    expect(JSON.stringify(f.receipts('resume-1'))).not.toContain('Use main.')
  })

  it('rejects oversized restricted answers before commit and permits a shorter corrected reply', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    expect(await f.reply(questionId, '語'.repeat(17_000))).toMatchObject({
      ok: false,
      error: { code: 'response_too_large' }
    })
    expect(f.answers(questionId)).toEqual([])
    expect(f.db.getQuestion(questionId)).toMatchObject({
      status: 'pending',
      answer_body: null,
      answer_message_id: null
    })
    expect(await f.reply(questionId, 'Use main.', 'reply-shorter')).toMatchObject({ ok: true })
    expect(await f.worker.resume(questionId)).toMatchObject({
      ok: true,
      questionId,
      answer: 'Use main.'
    })
    expect(f.answers(questionId)).toEqual([
      { id: expect.any(String), body: 'Use main.', read: 1, delivered_at: expect.any(String) }
    ])
  })

  it('preserves unrestricted reply size for questions without bounded channel provenance', async () => {
    const f = setup()
    const { message } = f.db.createQuestion({
      runId: f.worker.binding.runId,
      dispatchId: f.worker.binding.dispatchId,
      askerHandle: f.worker.binding.terminalHandle,
      question: 'A question from the existing direct route'
    })
    const body = '語'.repeat(17_000)
    expect(await f.reply(message.id, body)).toMatchObject({ ok: true })
    expect(f.db.getQuestion(message.id)).toMatchObject({ status: 'answered', answer_body: body })
  })

  it('leaves an oversized correlated notice unread with the question still pending', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    workerAskNotices(
      f.runtime,
      'dropped:withdrawn'
    )({
      messageId: questionId,
      taker: 'dropped:withdrawn',
      kind: 'worker-ask'
    })
    const notice = f.db.insertMessage({
      runId: f.worker.binding.runId,
      from: `run:${f.worker.binding.runId}`,
      to: `dispatch:${f.worker.binding.dispatchId}`,
      type: 'status',
      subject: 'Question notice',
      body: '語'.repeat(17_000),
      threadId: questionId
    })
    expect(await f.worker.resume(questionId)).toMatchObject({
      ok: false,
      code: 'response_too_large'
    })
    expect(f.db.getMessageById(notice.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(f.db.getQuestion(questionId)).toMatchObject({ status: 'pending', told: 'dropped' })
    expect(JSON.stringify(f.receipts('resume-1'))).not.toContain(notice.body)
  })

  it('times out without closing the question and allows a new bounded resume to take the later answer', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    expect(await f.worker.resume(questionId, 'resume-timeout', 0)).toMatchObject({
      ok: true,
      questionId,
      answer: null,
      timedOut: true,
      cancelled: false,
      connectionLost: false
    })
    expect(f.db.getQuestion(questionId)).toMatchObject({
      status: 'pending',
      answer_message_id: null
    })
    expect(await f.reply(questionId)).toMatchObject({ ok: true })
    expect(await f.worker.resume(questionId, 'resume-after-timeout')).toMatchObject({
      ok: true,
      questionId,
      answer: 'Use main.',
      timedOut: false
    })
    expect(await f.worker.receipt('resume-timeout')).toMatchObject({
      ok: true,
      state: 'completed',
      answer: null,
      timedOut: true
    })
  })

  it('cancels a waiting resume without taking its late answer or cancelling the question', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    const waiting = observeWait(f.runtime)
    const controller = new AbortController()
    const pending = f.worker.resume(questionId, 'resume-cancelled', 60_000, controller.signal)
    try {
      await Promise.race([
        waiting,
        pending.then(() => {
          throw new Error('Resume ended before waiting')
        })
      ])
      controller.abort()
      expect(await f.reply(questionId)).toMatchObject({ ok: true })
      expect(await pending).toMatchObject({
        ok: true,
        questionId,
        answer: null,
        cancelled: true,
        connectionLost: true,
        timedOut: false
      })
      expect(f.answers(questionId)).toEqual([
        {
          id: expect.any(String),
          body: 'Use main.',
          read: 0,
          delivered_at: null
        }
      ])
      expect(f.db.getQuestion(questionId)?.status).toBe('answered')
      expect(await f.worker.receipt('resume-cancelled')).toMatchObject({
        ok: true,
        state: 'completed',
        answer: null,
        cancelled: true
      })
    } finally {
      controller.abort()
      await pending
    }
  })

  it('refuses a waiting process replacement before reading its answer', async () => {
    const f = setup()
    const questionId = await ask(f.worker)
    const waiting = observeWait(f.runtime)
    const controller = new AbortController()
    const pending = f.worker.resume(questionId, 'resume-replaced', 60_000, controller.signal)
    const notification = vi.spyOn(f.runtime, 'notifyMessageArrived')
    try {
      await Promise.race([
        waiting,
        pending.then(() => {
          throw new Error('Resume ended before waiting')
        })
      ])
      vi.mocked(f.runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
        handle === 'term_worker' ? 'replacement-process' : `runtime_test:${handle}:1`
      )
      expect(await f.reply(questionId)).toMatchObject({ ok: true })
      expect(await pending).toMatchObject({
        ok: false,
        code: expect.stringMatching(/^(forbidden|consumer_fenced)$/)
      })
      expect(f.answers(questionId)).toEqual([
        {
          id: expect.any(String),
          body: 'Use main.',
          read: 0,
          delivered_at: null
        }
      ])
      expect(notification).toHaveBeenCalledWith(`dispatch:${f.worker.binding.dispatchId}`, 'status')
      expect(await f.worker.receipt('resume-replaced')).toMatchObject({
        ok: false,
        code: 'forbidden'
      })
      expect(f.db.getTask(f.worker.binding.taskId)?.status).toBe('dispatched')
    } finally {
      controller.abort()
      await pending
    }
  })

  it('recovers a question committed before notification failure without creating another question', async () => {
    const f = setup()
    let committedAtFault: { question: string; receipt: unknown } | undefined
    vi.spyOn(f.runtime, 'notifyMessageArrived').mockImplementation(() => {
      const question = f.questions()[0]
      if (typeof question?.message_id === 'string') {
        committedAtFault = { question: question.message_id, receipt: f.receipts('ask-1') }
      }
      throw new Error('Notification lost after question commit')
    })
    const questionId = await ask(f.worker)
    expect(f.db.getQuestion(questionId)).toMatchObject({
      status: 'pending',
      answer_message_id: null
    })
    expect(await f.worker.receipt('ask-1')).toMatchObject({
      ok: true,
      state: 'completed',
      questionId,
      pending: true,
      answer: null
    })
    expect(await f.worker.ask()).toMatchObject({
      ok: true,
      questionId,
      pending: true,
      replayed: true
    })
    expect(f.questions()).toEqual([{ message_id: questionId }])
    expect(f.receipts('ask-1')).toEqual([{ state: 'completed', receipt: expect.any(String) }])
    expect(committedAtFault).toEqual({
      question: questionId,
      receipt: [{ state: 'completed', receipt: expect.any(String) }]
    })
    expect(f.db.getMessageById(questionId)).toMatchObject({ read: 0, delivered_at: null })
  })
})
