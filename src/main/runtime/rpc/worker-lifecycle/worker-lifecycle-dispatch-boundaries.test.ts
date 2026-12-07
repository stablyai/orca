import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../dispatcher'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { createWorkerLifecycleGrant } from './worker-lifecycle-grant'

const PANES = {
  term_worker_a: 'tab_worker_a:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  term_worker_b: 'tab_worker_b:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
}
const REPORT = {
  id: 'report',
  operation: 'worker_done',
  requestId: 'same-worker-report-id',
  outcome: 'succeeded',
  body: 'Only the current worker may settle its own dispatch.'
}

describe('restricted reports across formal dispatch boundaries', () => {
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
      handle === 'term_worker_a'
        ? PANES.term_worker_a
        : handle === 'term_worker_b'
          ? PANES.term_worker_b
          : handle === 'term_coord'
            ? harness.coordinatorPaneKey
            : null
    )
    const createWorker = (handle: keyof typeof PANES) => {
      const task = db.createTask({ spec: `Report only for ${handle}` })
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
      const grant = createWorkerLifecycleGrant(runtime, binding, { assertNativeActive() {} })
      return {
        binding,
        grant,
        state: () => ({
          task: db.getTask(binding.taskId),
          dispatch: db.getDispatchContextById(binding.dispatchId),
          worker: db.getWorkerDispatch(binding.dispatchId)
        })
      }
    }
    return {
      db,
      runtime,
      createWorker,
      reportReceipts: () =>
        db.db
          .prepare('SELECT caller_fingerprint, state FROM mutation_receipts WHERE request_id = ?')
          .all(REPORT.requestId)
    }
  }

  it('refuses a prepared report after formal worker-stop without restoring the stopped assignment', async () => {
    const { db, runtime, createWorker, reportReceipts } = setup()
    const worker = createWorker('term_worker_a')
    const prepared = worker.grant.prepare(REPORT)
    // Only terminal observation and OS close are substituted; stop admission and DB transitions are real.
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
      handle: worker.binding.terminalHandle,
      ptyId: 'pty-worker-a',
      worktreeId: 'repo::workers',
      worktreePath: '/fixture',
      branch: 'fixture',
      tabId: 'tab_worker_a',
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
    vi.spyOn(runtime, 'closeTerminal').mockResolvedValue({
      handle: worker.binding.terminalHandle,
      tabId: 'tab_worker_a',
      ptyKilled: true
    })
    const stopped = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'stop',
      authToken: 'test-token',
      method: 'orchestration.workerStop',
      params: { dispatch: worker.binding.dispatchId },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'stop-worker-a'
    })
    expect(stopped).toMatchObject({ ok: true, result: { state: 'stopped' } })
    expect(worker.state()).toMatchObject({
      task: { status: 'blocked' },
      dispatch: { status: 'failed', last_failure: 'stopped' },
      worker: { state: 'stopped', stage: 'process_stopped' }
    })
    expect(worker.state().dispatch?.capability_revoked_at).toEqual(expect.any(String))
    const stoppedState = worker.state()
    const mailbox = db.getInbox(100)
    const response = await new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: prepared.scope
    }).dispatch(prepared.request)
    expect(response).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(worker.state()).toEqual(stoppedState)
    expect(db.getInbox(100)).toEqual(mailbox)
    expect(reportReceipts()).toEqual([])
    expect(() => worker.grant.prepare(REPORT)).toThrow(/no longer active/)
  })

  it('isolates two real dispatches and their same-ID receipts when worker A submits worker B input', async () => {
    const { db, runtime, createWorker, reportReceipts } = setup()
    const a = createWorker('term_worker_a')
    const b = createWorker('term_worker_b')
    const preparedA = a.grant.prepare(REPORT)
    const preparedB = b.grant.prepare(REPORT)
    const dispatcherA = new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: preparedA.scope
    })
    const before = { a: a.state(), b: b.state(), mailbox: db.getInbox(100) }
    expect(await dispatcherA.dispatch(preparedB.request)).toMatchObject({
      ok: false,
      error: {
        code: 'forbidden',
        message: 'Worker lifecycle admission does not match this request.'
      }
    })
    expect({ a: a.state(), b: b.state(), mailbox: db.getInbox(100) }).toEqual(before)
    expect(reportReceipts()).toEqual([])

    const dispatcherB = new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: preparedB.scope
    })
    expect(await dispatcherB.dispatch(preparedB.request)).toMatchObject({
      ok: true,
      result: {
        lifecycle: {
          action: 'completed',
          taskId: b.binding.taskId,
          dispatchId: b.binding.dispatchId
        }
      }
    })
    expect(b.state()).toMatchObject({
      task: { status: 'completed' },
      dispatch: { status: 'completed' },
      worker: { state: 'succeeded' }
    })
    expect(a.state()).toEqual(before.a)
    expect(db.getInbox(100).filter((message) => message.type === 'worker_done')).toHaveLength(1)
    const queryA = a.grant.prepare({
      id: 'query-a',
      operation: 'receipt',
      requestId: REPORT.requestId
    })
    const receiptA = await new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: queryA.scope
    }).dispatch(queryA.request)
    expect(receiptA).toMatchObject({
      ok: true,
      result: { state: 'absent' }
    })
    if (preparedB.scope.kind !== 'worker-lifecycle') {
      throw new Error('Expected restricted worker scope')
    }
    expect(reportReceipts()).toEqual([
      { caller_fingerprint: preparedB.scope.admission.fingerprint, state: 'completed' }
    ])
  })
})
