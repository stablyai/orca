import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../dispatcher'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { defineOrchestrationMethod } from '../methods/orchestration/access/orchestration-method-access'
import { ORCHESTRATION_SEND_METHODS } from '../methods/orchestration/messaging/send-methods'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createWorkerLifecycleGrant } from './worker-lifecycle-grant'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'

const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PROCESS = 'runtime_test:term_worker:1'
const REPORT = {
  id: 'report',
  operation: 'worker_done',
  requestId: 'custody-report',
  outcome: 'succeeded',
  body: 'The report may be applied only through its current limited grant.'
}

describe('worker lifecycle admission and commit custody', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  function setup() {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Run fixture is missing')
    }
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? WORKER_PANE : harness.coordinatorPaneKey
    )
    vi.mocked(runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === 'term_worker' ? PROCESS : `runtime_test:${handle}:1`
    )
    const task = db.createTask({ spec: 'Apply reports only through their current limited grant' })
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
      processIncarnation: PROCESS,
      worktreeId: 'repo::worker',
      effects: [],
      setupState: 'not_applicable',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    let nativeActive = true
    const binding = {
      taskId: task.id,
      dispatchId: started.dispatch.id,
      runId: activeRunId,
      terminalHandle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: PROCESS,
      runtimeEpoch: runtime.getRuntimeId()
    }
    const assertNativeActive = () => {
      if (!nativeActive) {
        throw new Error('Native custody ended')
      }
    }
    const grant = createWorkerLifecycleGrant(runtime, binding, { assertNativeActive })
    return {
      db,
      runtime,
      binding,
      native: { assertAuthenticated: assertNativeActive, assertActive: assertNativeActive },
      taskId: task.id,
      dispatchId: started.dispatch.id,
      grant,
      endNativeCustody: () => {
        nativeActive = false
      },
      messages: () => db.getInbox(100).filter((message) => message.from_handle === 'term_worker')
    }
  }

  it.each(['grant', 'native'] as const)(
    'refuses a report when %s custody ends after the handler starts but before commit',
    async (source) => {
      const { db, runtime, taskId, dispatchId, grant, endNativeCustody, messages } = setup()
      const original = ORCHESTRATION_SEND_METHODS[0]
      let entered = false
      const duringRouting = defineOrchestrationMethod({
        ...original,
        access: {
          kind: 'writes',
          caller: 'from',
          callerPane: 'senderPaneKey',
          server: 'on',
          targets: { to: 'party', threadId: 'message', run: 'run', payload: 'dispatch' }
        },
        handler(params, context) {
          const pending = original.handler(params, context)
          entered = true
          // The real handler has yielded in recipient routing without committing mail yet.
          expect(messages()).toHaveLength(0)
          if (source === 'grant') {
            grant.revoke()
          } else {
            endNativeCustody()
          }
          return pending
        }
      })
      const prepared = grant.prepare(REPORT)
      const result = await new RpcDispatcher({
        runtime,
        methods: [duringRouting],
        callerScope: prepared.scope
      }).dispatch(prepared.request)
      expect(entered).toBe(true)
      expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(messages()).toHaveLength(0)
      expect(db.getTask(taskId)?.status).toBe('dispatched')
      expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
    }
  )

  it.each([
    { from: 'term_another_worker' },
    { payload: JSON.stringify({ dispatchId: 'dispatch_another', outcome: 'succeeded' }) }
  ])('rejects a changed sender or Dispatch before admitting any mail: %j', async (change) => {
    const { db, runtime, taskId, grant, messages } = setup()
    const prepared = grant.prepare(REPORT)
    const params = prepared.request.params
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new Error('Expected prepared report params')
    }
    const result = await new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: prepared.scope
    }).dispatch({ ...prepared.request, params: { ...params, ...change } })
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'forbidden',
        message: 'Worker lifecycle admission does not match this request.'
      }
    })
    expect(messages()).toHaveLength(0)
    expect(db.getTask(taskId)?.status).toBe('dispatched')
  })

  it('rejects an owner RPC at the method scope boundary', async () => {
    const { db, runtime, taskId, grant, messages } = setup()
    const prepared = grant.prepare(REPORT)
    const result = await new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: prepared.scope
    }).dispatch({ ...prepared.request, method: 'orchestration.reset', params: { tasks: true } })
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'forbidden',
        message: "Method 'orchestration.reset' is not available to a worker lifecycle caller"
      }
    })
    expect(messages()).toHaveLength(0)
    expect(db.getTask(taskId)?.status).toBe('dispatched')
  })

  it('keeps the worker receipt namespace when transport options claim owner and paired authority', async () => {
    const { db, runtime, dispatchId, grant, messages } = setup()
    const prepared = grant.prepare(REPORT)
    if (prepared.scope.kind !== 'worker-lifecycle') {
      throw new Error('Expected worker scope')
    }
    const fingerprint = prepared.scope.admission.fingerprint
    const ownerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()
    const result = await new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: prepared.scope
    }).dispatch(prepared.request, {
      callerScope: { kind: 'owner' },
      caller: { kind: 'local-cli' },
      authenticatedCallerFingerprint: ownerFingerprint,
      clientKind: 'runtime',
      pairedDeviceId: 'unrelated-device'
    })
    expect(result).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'completed', dispatchId } }
    })
    expect(db.getMutationReceipt(fingerprint, REPORT.requestId)?.state).toBe('completed')
    expect(db.getMutationReceipt(ownerFingerprint, REPORT.requestId)).toBeUndefined()
    expect(db.getMutationReceipt('unrelated-device', REPORT.requestId)).toBeUndefined()
    expect(messages()).toHaveLength(1)
  })

  it('returns the committed lifecycle verdict after notification throws', async () => {
    const { db, runtime, binding, native, messages } = setup()
    const endpoint = createWorkerLifecycleEndpoint(runtime, binding, native)
    let committedBeforeNudge = false
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {
      committedBeforeNudge = db.getDispatchContextById(binding.dispatchId)?.status === 'completed'
      throw new Error('Notification unavailable after commit')
    })
    const result = await endpoint.handle(
      { ...REPORT, type: 'request', operation: 'worker_done', outcome: 'succeeded' },
      new AbortController().signal
    )
    expect(committedBeforeNudge).toBe(true)
    expect(db.getTask(binding.taskId)?.status).toBe('completed')
    expect(
      db.db
        .prepare('SELECT state FROM mutation_receipts WHERE request_id = ?')
        .all(REPORT.requestId)
    ).toEqual([{ state: 'completed' }])
    expect(messages()).toHaveLength(1)
    expect(result).toMatchObject({
      ok: true,
      requestId: REPORT.requestId,
      settlement: 'accepted',
      outcome: 'succeeded',
      dispatchId: binding.dispatchId
    })
  })
})
