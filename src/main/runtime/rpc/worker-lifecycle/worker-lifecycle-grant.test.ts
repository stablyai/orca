import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../dispatcher'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { AGENT_CONVERSATION_METHODS } from '../methods/agent-conversations/agent-conversation-methods'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import {
  createWorkerLifecycleGrant,
  type PreparedWorkerLifecycleRequest,
  type WorkerLifecycleHostBinding
} from './worker-lifecycle-grant'

const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const LOCAL = JSON.stringify({ kind: 'local', hostId: 'local' })
const REPORT = {
  id: 'rpc-report',
  operation: 'worker_done',
  requestId: 'report-1',
  outcome: 'succeeded',
  body: 'Implemented and validated the assigned change.'
}

describe('worker lifecycle grant custody and durable reporting', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  function setup(options: { hostScope?: string; ownership?: 'created' | 'external' } = {}) {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Run fixture is missing')
    }
    let incarnation = 'runtime_test:term_worker:1'
    let nativeActive = true
    let clockOffset = 0
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker'
        ? WORKER_PANE
        : handle === 'term_coord'
          ? harness.coordinatorPaneKey
          : null
    )
    vi.mocked(runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === 'term_worker' ? incarnation : `runtime_test:${handle}:1`
    )
    const task = db.createTask({ spec: 'Report through restricted lifecycle custody' })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      runtimeEpoch: runtime.getRuntimeId()
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: incarnation,
      worktreeId: 'repo::worker',
      effects: [],
      setupState: 'not_applicable',
      hostScope: options.hostScope ?? LOCAL,
      terminalOwnership: options.ownership ?? 'created'
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    const binding: WorkerLifecycleHostBinding = {
      taskId: task.id,
      dispatchId: started.dispatch.id,
      runId: activeRunId,
      terminalHandle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: incarnation,
      runtimeEpoch: runtime.getRuntimeId()
    }
    const createGrant = () =>
      createWorkerLifecycleGrant(runtime, binding, {
        now: () => Date.UTC(2026, 0, 1) + clockOffset,
        assertNativeActive: () => {
          if (!nativeActive) {
            throw new Error('Native custody ended')
          }
        }
      })
    const dispatch = (prepared: PreparedWorkerLifecycleRequest, beforeInvoke?: () => void) =>
      new RpcDispatcher({
        runtime,
        methods: ORCHESTRATION_METHODS,
        callerScope: prepared.scope
      }).dispatch(prepared.request, { beforeInvoke })
    const messages = () =>
      db.getInbox(100).filter((message) => message.from_handle === 'term_worker')
    return {
      db,
      runtime,
      binding,
      createGrant,
      dispatch,
      messages,
      replaceProcess: () => {
        incarnation = 'runtime_test:term_worker:2'
      },
      restoreProcess: () => {
        incarnation = binding.processIncarnation
      },
      setNativeActive: (active: boolean) => {
        nativeActive = active
      },
      advanceClock: (milliseconds: number) => {
        clockOffset += milliseconds
      }
    }
  }

  it.each(['succeeded', 'failed'] as const)(
    'commits %s through the dispatcher and limits completion to old receipt reads',
    async (outcome) => {
      const fixture = setup()
      const { db, binding, dispatch, messages, advanceClock } = fixture
      const grant = fixture.createGrant()
      const prepared = grant.prepare({ ...REPORT, outcome })
      if (prepared.scope.kind !== 'worker-lifecycle') {
        throw new Error('Wrong caller scope')
      }
      const fingerprint = prepared.scope.admission.fingerprint
      const result = await dispatch(prepared)

      expect(result).toMatchObject({
        ok: true,
        result: {
          lifecycle: {
            action: outcome === 'succeeded' ? 'completed' : 'failed',
            dispatchId: binding.dispatchId
          },
          mutation: { requestId: 'report-1', replayed: false }
        }
      })
      expect(db.getTask(binding.taskId)?.status).toBe(
        outcome === 'succeeded' ? 'completed' : 'failed'
      )
      expect(db.getDispatchContextById(binding.dispatchId)?.status).toBe(
        outcome === 'succeeded' ? 'completed' : 'failed'
      )
      expect(db.getMutationReceipt(fingerprint, 'report-1')?.state).toBe('completed')
      expect(
        db.getMutationReceipt(db.getOrCreateLocalMutationCallerFingerprint(), 'report-1')
      ).toBeUndefined()
      expect(() => grant.prepare(REPORT)).toThrow(/receipt inspection only/)
      expect(() =>
        grant.prepare({ id: 'query', operation: 'receipt', requestId: 'someone-else' })
      ).toThrow(/does not own/)

      const query = () =>
        grant.prepare({ id: 'query', operation: 'receipt', requestId: 'report-1' })
      expect(await dispatch(query())).toMatchObject({
        ok: true,
        result: {
          requestId: 'report-1',
          state: 'completed',
          receipt: { lifecycle: { action: outcome === 'succeeded' ? 'completed' : 'failed' } }
        }
      })
      // Receipt eviction cannot turn a completed grant back into permission to send.
      db.db
        .prepare('DELETE FROM mutation_receipts WHERE caller_fingerprint = ? AND request_id = ?')
        .run(fingerprint, 'report-1')
      expect(await dispatch(query())).toMatchObject({ ok: true, result: { state: 'absent' } })
      expect(messages()).toHaveLength(1)
      advanceClock(120_001)
      expect(query).toThrow(/no longer active/)
    }
  )

  it('installs authenticated custody before activation and admits reports only afterward', async () => {
    const fixture = setup()
    let active = false
    const endpoint = createWorkerLifecycleEndpoint(fixture.runtime, fixture.binding, {
      assertAuthenticated: () => {},
      assertActive: () => {
        if (!active) {
          throw new Error('Not activated')
        }
      }
    })
    active = true
    const answer = await endpoint.handle(
      { ...REPORT, type: 'request', operation: 'worker_done', outcome: 'succeeded' },
      new AbortController().signal
    )
    expect(answer).toMatchObject({ ok: true, requestId: 'report-1', settlement: 'accepted' })
    expect(fixture.messages()).toHaveLength(1)
  })

  it('refuses a report before native activation without durable mutation', async () => {
    const fixture = setup()
    const endpoint = createWorkerLifecycleEndpoint(fixture.runtime, fixture.binding, {
      assertAuthenticated: () => {},
      assertActive: () => {
        throw new Error('Not activated')
      }
    })
    const answer = await endpoint.handle(
      { ...REPORT, type: 'request', operation: 'worker_done', outcome: 'succeeded' },
      new AbortController().signal
    )
    expect(answer).toMatchObject({ ok: false, code: 'forbidden' })
    expect(fixture.messages()).toHaveLength(0)
    expect(fixture.db.getDispatchContextById(fixture.binding.dispatchId)?.status).toBe('dispatched')
  })

  it('retries the same identity after failure before durable admission without duplicating completion', async () => {
    const fixture = setup()
    const grant = fixture.createGrant()
    const original = grant.prepare(REPORT)
    expect(
      await fixture.dispatch(original, () => {
        throw new Error('Before receipt admission')
      })
    ).toMatchObject({ ok: false })
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS count FROM mutation_receipts').get()).toEqual({
      count: 0
    })
    expect(() => grant.prepare({ ...REPORT, body: 'Different result' })).toThrow(/different input/)
    const retry = grant.prepare({ ...REPORT, id: 'rpc-retry' })
    expect(await fixture.dispatch(retry)).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'completed' } }
    })
    expect(fixture.messages()).toHaveLength(1)
    expect(() => grant.prepare(REPORT)).toThrow(/receipt inspection only/)
  })

  it('fences a receipt-write attempt even if the writer throws and the row later disappears', async () => {
    const f = setup()
    const grant = f.createGrant()
    const begin = f.db.beginMutationReceipt.bind(f.db)
    const fail = vi.spyOn(f.db, 'beginMutationReceipt').mockImplementationOnce((...args) => {
      begin(...args)
      throw new Error('Lost acknowledgement after writing pending receipt')
    })
    expect(await f.dispatch(grant.prepare(REPORT))).toMatchObject({ ok: false })
    fail.mockRestore()
    expect(f.db.db.prepare('SELECT COUNT(*) AS count FROM mutation_receipts').get()).toEqual({
      count: 1
    })
    f.db.db.prepare('DELETE FROM mutation_receipts').run()
    expect(await f.dispatch(grant.prepare(REPORT))).toMatchObject({
      ok: false,
      error: { code: 'retry_not_replayable', data: { reason: 'receipt_absent' } }
    })
    expect(f.messages()).toHaveLength(0)
  })

  it('rechecks the heartbeat budget for a previously prepared concurrent identity', async () => {
    const f = setup()
    const grant = f.createGrant()
    const first = grant.prepare({ id: 'beat-1', operation: 'heartbeat', requestId: 'beat-1' })
    const second = grant.prepare({ id: 'beat-2', operation: 'heartbeat', requestId: 'beat-2' })
    expect(await f.dispatch(first)).toMatchObject({ ok: true })
    expect(await f.dispatch(second)).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    expect(
      f.db.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE type='heartbeat'").get()
    ).toEqual({ count: 1 })
  })

  it('rechecks custody after admission and never recovers a revoked native connection', async () => {
    const fixture = setup()
    const grant = fixture.createGrant()
    const prepared = grant.prepare(REPORT)
    expect(await fixture.dispatch(prepared, () => fixture.setNativeActive(false))).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    expect(fixture.messages()).toHaveLength(0)
    fixture.setNativeActive(true)
    expect(() => grant.prepare(REPORT)).toThrow(/no longer active/)
  })

  it('permanently refuses a replaced process even if the old runtime record returns', async () => {
    const fixture = setup()
    const grant = fixture.createGrant()
    const prepared = grant.prepare(REPORT)
    fixture.replaceProcess()
    expect(await fixture.dispatch(prepared)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    fixture.restoreProcess()
    expect(() => grant.prepare(REPORT)).toThrow(/no longer active/)
    expect(fixture.messages()).toHaveLength(0)
  })

  it('revokes when the Run consumer generation changes', () => {
    const fixture = setup()
    const grant = fixture.createGrant()
    fixture.db.db
      .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
      .run(fixture.binding.runId)
    expect(() => grant.prepare(REPORT)).toThrow(/no longer active/)
  })

  it.each([
    { ownership: 'external' as const },
    { hostScope: JSON.stringify({ kind: 'ssh', targetId: 'other-host' }) }
  ])('refuses authority outside fresh local custody: %j', (options) => {
    const fixture = setup(options)
    expect(fixture.createGrant).toThrow(/no longer active/)
  })

  it('never evicts seen IDs to admit more work', () => {
    const fixture = setup()
    const grant = fixture.createGrant()
    for (let index = 0; index < 256; index += 1) {
      grant.prepare({ ...REPORT, requestId: `request-${index}` })
    }
    expect(() => grant.prepare({ ...REPORT, requestId: 'request-256' })).toThrow(/capacity/)
    const retry = grant.prepare({ ...REPORT, requestId: 'request-0' })
    if (retry.scope.kind !== 'worker-lifecycle') {
      throw new Error('Wrong caller scope')
    }
    expect(retry.scope.admission.requireExisting).toBe(false)
    expect(() => grant.prepare({ ...REPORT, requestId: 'request-0', body: 'Replacement' })).toThrow(
      /different input/
    )
  })

  it('reserves completion after ordinary request capacity is exhausted', async () => {
    const f = setup()
    const grant = f.createGrant()
    for (let index = 0; index < 255; index += 1) {
      grant.prepare({
        id: `check-${index}`,
        operation: 'check',
        requestId: `check-${index}`,
        waitMs: 0
      })
    }
    expect(() =>
      grant.prepare({ id: 'extra', operation: 'check', requestId: 'extra' })
    ).toThrowError(expect.objectContaining({ code: 'request_capacity_exhausted' }))
    expect(await f.dispatch(grant.prepare(REPORT))).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'completed' } }
    })
    expect(f.messages()).toHaveLength(1)
  })

  it.each([8 * 60 * 60 * 1_000, -1_000])(
    'permanently expires after an invalid clock shift of %i ms',
    (shift) => {
      const fixture = setup()
      const grant = fixture.createGrant()
      fixture.advanceClock(shift)
      expect(() => grant.prepare(REPORT)).toThrow(/no longer active/)
      fixture.advanceClock(-shift)
      expect(() => grant.prepare(REPORT)).toThrow(/no longer active/)
    }
  )

  it('refuses the checkpoint-resumable agent.send route before mutation admission', async () => {
    const fixture = setup()
    const prepared = fixture.createGrant().prepare(REPORT)
    const request = {
      ...prepared.request,
      method: 'agent.send',
      params: { handle: 'term_coord', message: 'Must not resume a chat checkpoint' }
    }
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      methods: [...ORCHESTRATION_METHODS, ...AGENT_CONVERSATION_METHODS],
      callerScope: prepared.scope
    })
    expect(await dispatcher.dispatch(request)).toMatchObject({
      ok: false,
      error: {
        code: 'forbidden',
        message: "Method 'agent.send' is not available to a worker lifecycle caller"
      }
    })
    expect(fixture.db.getTask(fixture.binding.taskId)?.status).toBe('dispatched')
    expect(fixture.messages()).toEqual([])
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS count FROM mutation_receipts').get()).toEqual({
      count: 0
    })
  })

  it('rejects extra authority inputs, malformed IDs and oversized UTF-8 bodies', () => {
    const fixture = setup()
    const grant = fixture.createGrant()
    for (const input of [
      { ...REPORT, dispatchId: 'another-dispatch' },
      { ...REPORT, interrupt: true },
      { ...REPORT, pendingMutationCheckpoint: { operationId: 'another-chat' } },
      { ...REPORT, body: ' ' },
      { ...REPORT, body: '語'.repeat(11_000) },
      { ...REPORT, requestId: 'bad\nrequest' },
      { ...REPORT, outcome: 'completed' },
      { ...REPORT, operation: 'receipt' }
    ]) {
      expect(() => grant.prepare(input)).toThrow(/Invalid worker lifecycle request/)
    }
    grant.revoke()
    expect(() => grant.prepare(REPORT)).toThrow(/no longer active/)
  })
})
