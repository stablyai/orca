import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../dispatcher'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import * as botMail from '../methods/orchestration/messaging/bot-chat-address'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'
import {
  createWorkerLifecycleGrant,
  type PreparedWorkerLifecycleRequest
} from './worker-lifecycle-grant'

const PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PROCESS = 'runtime_test:term_worker:1'
const REPORT = {
  type: 'request',
  id: 'report',
  operation: 'worker_done',
  requestId: 'recovery-report',
  outcome: 'succeeded',
  body: 'Keep the committed verdict while refusing stale authority and duplicate effects.'
} as const
const { type: _type, ...GRANT_REPORT } = REPORT

describe('worker lifecycle recovery without authority restoration', () => {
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
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? PANE : handle === 'term_coord' ? harness.coordinatorPaneKey : null
    )
    const task = db.createTask({ spec: 'Report with bounded recovery' })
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
      processIncarnation: PROCESS,
      runtimeEpoch: runtime.getRuntimeId()
    }
    db.prepareStartingWorkerAuthority({
      dispatchId: binding.dispatchId,
      handle: binding.terminalHandle,
      paneKey: PANE,
      processIncarnation: PROCESS,
      worktreeId: 'repo::worker',
      effects: [],
      setupState: 'not_applicable',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(binding.dispatchId)
    let nativeActive = true
    const assertActive = () => {
      if (!nativeActive) {
        throw new Error('Native custody ended')
      }
    }
    const native = { assertAuthenticated: assertActive, assertActive }
    const grant = createWorkerLifecycleGrant(runtime, binding, { assertNativeActive: assertActive })
    return {
      db,
      runtime,
      binding,
      grant,
      native,
      endNative: () => {
        nativeActive = false
      },
      dispatch: (prepared: PreparedWorkerLifecycleRequest) =>
        new RpcDispatcher({
          runtime,
          methods: ORCHESTRATION_METHODS,
          callerScope: prepared.scope
        }).dispatch(prepared.request),
      state: () => ({
        task: db.getTask(task.id),
        dispatch: db.getDispatchContextById(binding.dispatchId),
        worker: db.getWorkerDispatch(binding.dispatchId)
      }),
      messages: () => db.getInbox(100).filter((message) => message.from_handle === 'term_worker'),
      receipts: () =>
        db.db
          .prepare(
            'SELECT caller_fingerprint, state, receipt FROM mutation_receipts WHERE request_id = ?'
          )
          .all(REPORT.requestId)
    }
  }

  it('rejects a prepared report after an observed epoch change and never revives its old grant', async () => {
    const fixture = setup()
    const prepared = fixture.grant.prepare(GRANT_REPORT)
    const before = fixture.state()
    // Epoch observation is injected; this is not an app restart or native-process test.
    const epoch = vi.spyOn(fixture.runtime, 'getRuntimeId').mockReturnValue('replacement-runtime')
    expect(await fixture.dispatch(prepared)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    expect(fixture.state()).toEqual(before)
    expect(fixture.messages()).toEqual([])
    expect(fixture.receipts()).toEqual([])
    epoch.mockRestore()
    expect(() => fixture.grant.prepare(GRANT_REPORT)).toThrow(/no longer active/)
  })

  it('refuses a prepared receipt after process replacement without changing durable completion', async () => {
    const fixture = setup()
    expect(await fixture.dispatch(fixture.grant.prepare(GRANT_REPORT))).toMatchObject({ ok: true })
    expect(fixture.state()).toMatchObject({
      task: { status: 'completed' },
      dispatch: { status: 'completed' },
      worker: { state: 'succeeded' }
    })
    expect(fixture.receipts()).toMatchObject([{ state: 'completed' }])
    const query = { id: 'receipt', operation: 'receipt', requestId: REPORT.requestId }
    const prepared = fixture.grant.prepare(query)
    const before = {
      state: fixture.state(),
      receipts: fixture.receipts(),
      messages: fixture.messages()
    }
    vi.mocked(fixture.runtime.getTerminalProcessIncarnation).mockReturnValue('replacement-process')
    expect(await fixture.dispatch(prepared)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    expect({
      state: fixture.state(),
      receipts: fixture.receipts(),
      messages: fixture.messages()
    }).toEqual(before)
    vi.mocked(fixture.runtime.getTerminalProcessIncarnation).mockReturnValue(PROCESS)
    expect(() => fixture.grant.prepare(query)).toThrow(/no longer active/)
  })

  it('keeps committed success when the response fails and the endpoint can no longer read receipts', async () => {
    const fixture = setup()
    const endpoint = createWorkerLifecycleEndpoint(fixture.runtime, fixture.binding, fixture.native)
    vi.spyOn(fixture.runtime, 'notifyMessageArrived').mockImplementation(() => {
      expect(fixture.state().dispatch?.status).toBe('completed')
      fixture.endNative()
      throw new Error('Connection lost after durable commit')
    })
    const signal = new AbortController().signal
    expect(await endpoint.handle(REPORT, signal)).toMatchObject({
      ok: false,
      settlement: 'unknown',
      recovery: { operation: 'receipt', requestId: REPORT.requestId }
    })
    expect(fixture.state()).toMatchObject({
      task: { status: 'completed' },
      dispatch: { status: 'completed' },
      worker: { state: 'succeeded' }
    })
    expect(fixture.receipts()).toMatchObject([{ state: 'completed' }])
    expect(fixture.messages()).toHaveLength(1)
    const saved = fixture.receipts()
    expect(
      await endpoint.handle(
        { type: 'request', id: 'receipt', operation: 'receipt', requestId: REPORT.requestId },
        signal
      )
    ).toMatchObject({ ok: false, settlement: 'unknown', code: 'forbidden' })
    expect(await endpoint.handle({ ...REPORT, id: 'retry' }, signal)).toMatchObject({
      ok: false,
      settlement: 'unknown',
      code: 'forbidden'
    })
    expect(fixture.receipts()).toEqual(saved)
    expect(fixture.messages()).toHaveLength(1)
  })

  it('joins an admitted duplicate once, then refuses replay after real receipt pruning', async () => {
    const fixture = setup()
    const original = fixture.grant.prepare(GRANT_REPORT)
    const duplicate = fixture.grant.prepare({ ...GRANT_REPORT, id: 'duplicate' })
    const routing = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const joined = Promise.withResolvers<void>()
    const route = botMail.routeBotMail
    vi.spyOn(botMail, 'routeBotMail').mockImplementationOnce(async (...args) => {
      const result = await route(...args)
      routing.resolve()
      await resume.promise
      return result
    })
    const begin = fixture.db.beginMutationReceipt.bind(fixture.db)
    vi.spyOn(fixture.db, 'beginMutationReceipt').mockImplementation((...args) => {
      const result = begin(...args)
      if (result.disposition === 'pending') {
        joined.resolve()
      }
      return result
    })
    const first = fixture.dispatch(original)
    await Promise.race([
      routing.promise,
      first.then(() => {
        throw new Error('Original report settled before reaching routing')
      })
    ])
    const second = fixture.dispatch(duplicate)
    try {
      await Promise.race([
        joined.promise,
        second.then(() => {
          throw new Error('Duplicate settled without observing the pending receipt')
        })
      ])
      expect(fixture.messages()).toHaveLength(0)
      expect(fixture.receipts()).toMatchObject([{ state: 'pending' }])
    } finally {
      resume.resolve()
      await Promise.allSettled([first, second])
    }
    expect(await first).toMatchObject({ ok: true, result: { mutation: { replayed: false } } })
    expect(await second).toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
    expect(fixture.messages()).toHaveLength(1)
    expect(fixture.receipts()).toMatchObject([{ state: 'completed' }])
    const completed = fixture.state()
    // Age only the test receipt; the next real mutation invokes the production retention policy.
    fixture.db.db
      .prepare("UPDATE mutation_receipts SET updated_at = '2000-01-01' WHERE request_id = ?")
      .run(REPORT.requestId)
    expect(
      await new RpcDispatcher({
        runtime: fixture.runtime,
        methods: ORCHESTRATION_METHODS
      }).dispatch({
        id: 'other',
        authToken: 'test-token',
        method: 'orchestration.taskCreate',
        params: {
          spec: 'Trigger retention',
          run: fixture.binding.runId,
          callerTerminalHandle: 'term_coord'
        },
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: 'retention-trigger'
      })
    ).toMatchObject({ ok: true })
    expect(fixture.receipts()).toEqual([])
    const receipt = fixture.grant.prepare({
      id: 'receipt',
      operation: 'receipt',
      requestId: REPORT.requestId
    })
    expect(await fixture.dispatch(receipt)).toMatchObject({ ok: true, result: { state: 'absent' } })
    expect(() => fixture.grant.prepare(GRANT_REPORT)).toThrow(/receipt inspection only/)
    expect(fixture.state()).toEqual(completed)
    expect(fixture.messages()).toHaveLength(1)
  })
})
