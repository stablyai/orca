import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { WorkerLifecycleNativeRequest } from '../../../pty/worker-lifecycle/native-worker-lifecycle-broker'
import { RpcDispatcher } from '../dispatcher'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'

const PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CHECK = {
  type: 'request',
  id: 'check',
  operation: 'check',
  requestId: 'active-check',
  waitMs: 0
} as const

describe('active worker reads across receipt pruning and formal stop', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function setup() {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Missing test Run')
    }
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? PANE : handle === 'term_coord' ? harness.coordinatorPaneKey : null
    )
    const task = db.createTask({ spec: 'Keep active read retries and stopped waits fenced' })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      runtimeEpoch: runtime.getRuntimeId()
    })
    const binding = {
      taskId: task.id,
      dispatchId: started.dispatch.id,
      runId: activeRunId,
      terminalHandle: 'term_worker',
      paneKey: PANE,
      processIncarnation: 'runtime_test:term_worker:1',
      runtimeEpoch: runtime.getRuntimeId()
    }
    db.prepareStartingWorkerAuthority({
      dispatchId: binding.dispatchId,
      handle: binding.terminalHandle,
      paneKey: PANE,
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
    const owner = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    return {
      db,
      runtime,
      binding,
      send: (input: WorkerLifecycleNativeRequest, signal = new AbortController().signal) =>
        endpoint.handle(input, signal),
      owner: (method: string, params: Record<string, unknown>, requestId: string) =>
        owner.dispatch({
          id: requestId,
          authToken: 'test-token',
          method,
          params,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
          orchestrationRequestId: requestId
        }),
      mail: (body: string) =>
        db.insertMessage({
          runId: activeRunId,
          from: 'term_coord',
          senderPaneKey: harness.coordinatorPaneKey,
          to: `dispatch:${binding.dispatchId}`,
          type: 'status',
          subject: 'Instruction',
          body
        }),
      receipts: (requestId: string) =>
        db.db
          .prepare(
            'SELECT caller_fingerprint, state, receipt FROM mutation_receipts WHERE request_id = ?'
          )
          .all(requestId)
    }
  }

  type Fixture = ReturnType<typeof setup>

  async function ask(f: Fixture) {
    const response = await f.send({
      type: 'request',
      id: 'ask',
      operation: 'ask',
      requestId: 'own-question',
      question: 'Which branch?'
    })
    expect(response).toMatchObject({ ok: true, pending: true })
    if (typeof response.questionId !== 'string') {
      throw new Error('Question identity missing')
    }
    return response.questionId
  }

  async function prune(f: Fixture, requestId: string) {
    expect(f.receipts(requestId)).toMatchObject([{ state: 'completed' }])
    f.db.db
      .prepare("UPDATE mutation_receipts SET updated_at = '2000-01-01' WHERE request_id = ?")
      .run(requestId)
    expect(
      await f.owner(
        'orchestration.taskCreate',
        {
          spec: 'Trigger production receipt retention',
          run: f.binding.runId,
          callerTerminalHandle: 'term_coord'
        },
        'retention-trigger'
      )
    ).toMatchObject({ ok: true })
    expect(f.receipts(requestId)).toEqual([])
  }

  function stubPhysicalStop(f: Fixture) {
    vi.spyOn(f.runtime, 'showTerminal').mockResolvedValue({
      handle: 'term_worker',
      ptyId: 'pty-worker',
      worktreeId: 'repo::workers',
      worktreePath: '/fixture',
      branch: 'fixture',
      tabId: 'tab_worker',
      leafId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      title: 'worker',
      connected: true,
      writable: true,
      lastOutputAt: null,
      preview: '',
      paneRuntimeId: 1,
      rendererGraphEpoch: 1,
      verdict: 'live'
    })
    vi.spyOn(f.runtime, 'closeTerminal').mockResolvedValue({
      handle: 'term_worker',
      tabId: 'tab_worker',
      ptyKilled: true
    })
  }

  async function stopDuringWait(f: Fixture, request: WorkerLifecycleNativeRequest) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const entered = Promise.withResolvers<void>()
    const wait = f.runtime.waitForMessage.bind(f.runtime)
    vi.spyOn(f.runtime, 'waitForMessage').mockImplementation((...args) => {
      const pending = wait(...args)
      entered.resolve()
      return pending
    })
    const controller = new AbortController()
    let settled = false
    const pending = f.send(request, controller.signal).then((response) => {
      settled = true
      return response
    })
    try {
      await Promise.race([
        entered.promise,
        pending.then(() => {
          throw new Error('Read ended before waiting')
        })
      ])
      const late = f.mail('Unread instruction after the wait began')
      // Lose only the stop notification; the real waiter must be ended by grant invalidation.
      vi.spyOn(f.runtime, 'notifyMessageArrived').mockImplementation(() => {})
      stubPhysicalStop(f)
      expect(
        await f.owner(
          'orchestration.workerStop',
          {
            dispatch: f.binding.dispatchId
          },
          'formal-stop'
        )
      ).toMatchObject({ ok: true, result: { state: 'stopped' } })
      expect(f.db.getWorkerDispatch(f.binding.dispatchId)).toMatchObject({
        state: 'stopped',
        stage: 'process_stopped'
      })
      expect(f.db.getDispatchContextById(f.binding.dispatchId)).toMatchObject({
        status: 'failed',
        last_failure: 'stopped',
        capability_revoked_at: expect.any(String)
      })
      const completedAtStop = f
        .receipts(request.requestId)
        .filter((row) => row.state === 'completed')
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(settled).toBe(true)
      expect(await pending).toMatchObject({ ok: false, settlement: 'unknown', code: 'forbidden' })
      expect(controller.signal.aborted).toBe(false)
      const receiptsAfterStop = f.receipts(request.requestId)
      const identities = (rows: typeof receiptsAfterStop) =>
        rows.map(({ caller_fingerprint, state }) => ({ caller_fingerprint, state }))
      expect(identities(receiptsAfterStop)).toEqual(identities(completedAtStop))
      await yieldToEventLoop()
      expect(f.db.getMessageById(late.id)).toMatchObject({ read: 0, delivered_at: null })
      if (request.operation === 'check') {
        expect(f.db.getMessageById(late.id)?.to_handle).toBe(`run:${f.binding.runId}`)
      }
      expect(f.db.getTask(f.binding.taskId)?.status).toBe('blocked')
      expect(
        await f.send({
          type: 'request',
          id: 'done',
          operation: 'worker_done',
          requestId: 'after-stop',
          outcome: 'succeeded',
          body: 'Cannot revive the stopped dispatch'
        })
      ).toMatchObject({ ok: false, code: 'forbidden' })
      expect(f.receipts('after-stop')).toEqual([])
      return { completedAtStop, receiptsAfterStop }
    } finally {
      controller.abort()
      await pending
    }
  }

  it('does not consume later mail when an active check receipt was pruned', async () => {
    const f = setup()
    const first = f.mail('Original instruction')
    expect(await f.send(CHECK)).toMatchObject({ ok: true, messages: [{ id: first.id }] })
    const late = f.mail('Later instruction must remain unread')
    expect(await f.send(CHECK)).toMatchObject({
      ok: true,
      replayed: true,
      messages: [{ id: first.id }]
    })
    await prune(f, CHECK.requestId)
    expect(await f.send(CHECK)).toMatchObject({
      ok: false,
      settlement: 'unknown',
      code: 'retry_not_replayable'
    })
    expect(f.receipts(CHECK.requestId)).toEqual([])
    expect(f.db.getMessageById(late.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(f.db.getWorkerDispatch(f.binding.dispatchId)?.state).toBe('ready')
    expect(await f.send({ ...CHECK, id: 'fresh', requestId: 'fresh-check' })).toMatchObject({
      ok: true,
      messages: [{ id: late.id }]
    })
  })

  it('does not consume a later answer when an active timed-out resume receipt was pruned', async () => {
    const f = setup()
    const questionId = await ask(f)
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    })
    const request = {
      type: 'request',
      id: 'resume',
      operation: 'ask_resume',
      requestId: 'timed-out-resume',
      questionId,
      waitMs: 1_000
    } as const
    const controller = new AbortController()
    const pending = f.send(request, controller.signal)
    try {
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await pending).toMatchObject({ ok: true, answer: null, timedOut: true })
    } finally {
      controller.abort()
      await pending
    }
    expect(
      await f.owner(
        'orchestration.reply',
        {
          id: questionId,
          body: 'Use main.',
          from: 'term_coord',
          run: f.binding.runId
        },
        'late-answer'
      )
    ).toMatchObject({ ok: true })
    const answerId = f.db.getQuestion(questionId)?.answer_message_id
    if (!answerId) {
      throw new Error('Answer identity missing')
    }
    expect(await f.send(request)).toMatchObject({
      ok: true,
      replayed: true,
      answer: null,
      timedOut: true
    })
    await prune(f, request.requestId)
    expect(await f.send(request)).toMatchObject({
      ok: false,
      settlement: 'unknown',
      code: 'retry_not_replayable'
    })
    expect(f.receipts(request.requestId)).toEqual([])
    expect(f.db.getMessageById(answerId)).toMatchObject({ read: 0, delivered_at: null })
    expect(f.db.getWorkerDispatch(f.binding.dispatchId)?.state).toBe('ready')
    expect(await f.send({ ...request, id: 'fresh', requestId: 'fresh-resume' })).toMatchObject({
      ok: true,
      answer: 'Use main.',
      answerMessageId: answerId
    })
  })

  it('ends a waiting check after formal stop even when its stop notification is lost', async () => {
    const result = await stopDuringWait(setup(), { ...CHECK, waitMs: 60_000 })
    expect(result.receiptsAfterStop).toEqual([])
  })

  it('ends a waiting resume after formal stop and preserves the closed question', async () => {
    const f = setup()
    const questionId = await ask(f)
    const result = await stopDuringWait(f, {
      type: 'request',
      id: 'resume',
      operation: 'ask_resume',
      requestId: 'stopped-resume',
      questionId,
      waitMs: 60_000
    })
    expect(f.db.getQuestion(questionId)).toMatchObject({
      status: 'closed',
      answer_message_id: null
    })
    expect(result.completedAtStop).toHaveLength(1)
    expect(result.receiptsAfterStop).toHaveLength(1)
    const checkpoint = result.completedAtStop[0].receipt
    const final = result.receiptsAfterStop[0].receipt
    if (typeof checkpoint !== 'string' || typeof final !== 'string') {
      throw new Error('Resume receipt missing')
    }
    expect(JSON.parse(checkpoint)).toMatchObject({ accepted: true, cancelled: false })
    expect(JSON.parse(final)).toEqual({
      answer: null,
      messageId: questionId,
      threadId: questionId,
      timeoutMs: 60_000,
      timedOut: false,
      cancelled: true,
      connectionLost: true,
      mutation: { requestId: 'stopped-resume', replayed: false }
    })
  })
})
