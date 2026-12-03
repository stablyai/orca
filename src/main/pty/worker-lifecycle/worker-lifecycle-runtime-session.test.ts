import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import * as botMail from '../../runtime/rpc/methods/orchestration/messaging/bot-chat-address'
import type {
  WorkerLifecycleNativeRequest,
  WorkerLifecycleNativeResult
} from './native-worker-lifecycle-broker'
import { createWorkerLifecycleRuntimeSession } from './worker-lifecycle-runtime-session'

const PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SESSION = 'pty_worker'
const INCARNATION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const IDENTITY = { launchId: 'launch-worker', sessionId: SESSION, incarnationId: INCARNATION }
const REPORT: WorkerLifecycleNativeRequest = {
  type: 'request',
  id: 'report',
  operation: 'worker_done',
  requestId: 'runtime-session-report',
  outcome: 'succeeded',
  body: 'Commit only under the authenticated process owner and formal dispatch binding.'
}

describe('worker lifecycle runtime session custody', () => {
  const harness = createOrchestrationRpcHarness()
  const sessions: ReturnType<typeof createWorkerLifecycleRuntimeSession>[] = []
  afterEach(() => {
    for (const session of sessions.splice(0)) {
      session.close()
    }
    vi.restoreAllMocks()
    harness.cleanup()
  })

  function setup(
    options: {
      ptyId?: string
      incarnationId?: string
      formallyBind?: boolean
      onResponse?: (result: WorkerLifecycleNativeResult) => Promise<void>
    } = {}
  ) {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Run fixture is missing')
    }
    const ptyId = options.ptyId ?? SESSION
    const processIncarnation = `${ptyId}:${options.incarnationId ?? INCARNATION}`
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? PANE : harness.coordinatorPaneKey
    )
    vi.mocked(runtime.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === 'term_worker' ? processIncarnation : `runtime_test:${handle}:1`
    )
    vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockReturnValue({
      runtimeId: runtime.getRuntimeId(),
      terminalHandle: 'term_worker',
      ptyId,
      worktreeId: 'repo::worker',
      processIncarnation,
      paneKey: PANE,
      launchTokenHash: null,
      hostScope: { kind: 'local', hostId: 'local' }
    })
    const task = db.createTask({ spec: 'Keep process-owner custody through lifecycle commit' })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      runtimeEpoch: runtime.getRuntimeId()
    })
    if (options.formallyBind !== false) {
      db.prepareStartingWorkerAuthority({
        dispatchId: started.dispatch.id,
        handle: 'term_worker',
        paneKey: PANE,
        processIncarnation,
        worktreeId: 'repo::worker',
        effects: [],
        setupState: 'not_applicable',
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        terminalOwnership: 'created'
      })
      db.markWorkerDispatchReady(started.dispatch.id)
    }
    const binding = {
      taskId: task.id,
      dispatchId: started.dispatch.id,
      runId: activeRunId,
      terminalHandle: 'term_worker',
      paneKey: PANE,
      processIncarnation,
      runtimeEpoch: runtime.getRuntimeId()
    }
    const session = createWorkerLifecycleRuntimeSession({
      plan: {
        launchId: IDENTITY.launchId,
        helperPath: '/application/orca-worker-lifecycle',
        socketRoot: '/application/sockets',
        codexNativePath: '/application/codex',
        launcherPaths: []
      },
      sessionId: SESSION,
      paneKey: PANE,
      commandForPin: async () => 'codex'
    })
    sessions.push(session)
    const startedCommand = Promise.withResolvers<void>()
    const activationStarted = Promise.withResolvers<void>()
    const activationReply = Promise.withResolvers<void>()
    const response = Promise.withResolvers<WorkerLifecycleNativeResult>()
    const revoked = Promise.withResolvers<void>()
    session.launch.attach(async (input) => {
      if (input.action === 'start') {
        startedCommand.resolve()
      }
      if (input.action === 'activate') {
        activationStarted.resolve()
        await activationReply.promise
      }
      if (input.action === 'response') {
        response.resolve(input.result)
        await options.onResponse?.(input.result)
      }
      if (input.action === 'revoke') {
        revoked.resolve()
      }
    })
    return {
      db,
      runtime,
      binding,
      session,
      activationStarted: activationStarted.promise,
      activationReply,
      response: response.promise,
      revoked: revoked.promise,
      async authenticate() {
        session.launch.onEvent({
          ...IDENTITY,
          kind: 'ready',
          socketPath: '/application/sockets/worker',
          broker: { pid: 100, version: 1 }
        })
        await startedCommand.promise
        session.launch.onEvent({
          ...IDENTITY,
          kind: 'authenticated',
          codex: { pid: 101, version: 1 }
        })
      },
      report() {
        session.launch.onEvent({ ...IDENTITY, kind: 'request', request: REPORT })
      },
      messages: () => db.getInbox(100).filter((message) => message.from_handle === 'term_worker'),
      receipts: () =>
        db.db
          .prepare('SELECT state FROM mutation_receipts WHERE request_id = ?')
          .all(REPORT.requestId)
    }
  }

  function expectUnsettled(fixture: ReturnType<typeof setup>, dispatchStatus = 'dispatched') {
    expect(fixture.messages()).toHaveLength(0)
    expect(fixture.receipts()).toEqual([])
    expect(fixture.db.getTask(fixture.binding.taskId)?.status).toBe('dispatched')
    expect(fixture.db.getDispatchContextById(fixture.binding.dispatchId)?.status).toBe(
      dispatchStatus
    )
  }

  it.each([{ ptyId: 'another-pty' }, { incarnationId: 'replacement-incarnation' }])(
    'refuses a formal binding for another PTY or incarnation: %j',
    async (identity) => {
      const fixture = setup(identity)
      await fixture.authenticate()
      fixture.activationReply.resolve()
      await expect(fixture.session.activate(fixture.runtime, fixture.binding)).rejects.toThrow(
        /custody ended or changed identity/
      )
      fixture.report()
      expectUnsettled(fixture)
    }
  )

  it('requires formal database binding even after native authentication', async () => {
    const fixture = setup({ formallyBind: false })
    await fixture.authenticate()
    fixture.activationReply.resolve()
    await expect(fixture.session.activate(fixture.runtime, fixture.binding)).rejects.toThrow(
      /no longer active/
    )
    fixture.report()
    expectUnsettled(fixture, 'pending')
    expect(fixture.db.getWorkerTerminalResourceByOwner(fixture.binding.dispatchId)).toBeUndefined()
  })

  it('revokes a report received before activation without creating a receipt', async () => {
    const fixture = setup()
    await fixture.authenticate()
    fixture.report()
    await fixture.revoked
    await expect(fixture.session.activate(fixture.runtime, fixture.binding)).rejects.toThrow(
      /custody ended or changed identity/
    )
    expectUnsettled(fixture)
  })

  it('revokes simultaneous activation attempts before either can admit a report', async () => {
    const fixture = setup()
    await fixture.authenticate()
    fixture.activationReply.resolve()
    // Start both in one turn: neither has crossed the custody await or installed its endpoint.
    const first = fixture.session.activate(fixture.runtime, fixture.binding)
    const second = fixture.session.activate(fixture.runtime, fixture.binding)
    const outcomes = await Promise.allSettled([first, second])
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({
        status: 'rejected',
        reason: { message: 'Worker lifecycle custody ended or changed identity.' }
      })
    }
    await fixture.revoked
    fixture.report()
    expectUnsettled(fixture)
  })

  it('accepts the first native request before the activate RPC reply arrives', async () => {
    const fixture = setup()
    await fixture.authenticate()
    const activation = fixture.session.activate(fixture.runtime, fixture.binding)
    try {
      await fixture.activationStarted
      fixture.report()
      expect(await fixture.response).toMatchObject({
        ok: true,
        settlement: 'accepted',
        requestId: REPORT.requestId,
        dispatchId: fixture.binding.dispatchId
      })
      expect(fixture.messages()).toHaveLength(1)
      expect(fixture.receipts()).toEqual([{ state: 'completed' }])
      expect(fixture.db.getTask(fixture.binding.taskId)?.status).toBe('completed')
      expect(fixture.db.getDispatchContextById(fixture.binding.dispatchId)?.status).toBe(
        'completed'
      )
    } finally {
      fixture.activationReply.resolve()
      await activation
    }
    fixture.session.close()
    expect(fixture.receipts()).toEqual([{ state: 'completed' }])
    expect(fixture.db.getDispatchContextById(fixture.binding.dispatchId)?.status).toBe('completed')
  })

  it('rejects commit after the process-owner connection closes during real routing', async () => {
    const fixture = setup()
    await fixture.authenticate()
    fixture.activationReply.resolve()
    await fixture.session.activate(fixture.runtime, fixture.binding)
    const routingEntered = Promise.withResolvers<void>()
    const resumeRouting = Promise.withResolvers<void>()
    const originalRoute = botMail.routeBotMail
    vi.spyOn(botMail, 'routeBotMail').mockImplementation(async (...args) => {
      const route = await originalRoute(...args)
      routingEntered.resolve()
      await resumeRouting.promise
      return route
    })
    // Observe the real dispatch promise so assertions run after its transaction and receipt cleanup.
    const dispatch = vi.spyOn(RpcDispatcher.prototype, 'dispatch')
    fixture.report()
    await routingEntered.promise
    const pending = dispatch.mock.results[0]
    if (pending?.type !== 'return') {
      throw new Error('The report did not enter its dispatcher')
    }
    expect(fixture.messages()).toHaveLength(0)
    expect(fixture.receipts()).toEqual([{ state: 'pending' }])
    fixture.session.launch.onClosed()
    resumeRouting.resolve()
    expect(await pending.value).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expectUnsettled(fixture)
  })

  it.each([false, true, 'duplicate', 'ack-error'] as const)(
    'queues one admitted request behind the response acknowledgement; cancelled=%s',
    async (cancelled) => {
      const firstAcknowledgement = Promise.withResolvers<void>()
      const completion = Promise.withResolvers<WorkerLifecycleNativeResult>()
      const fixture = setup({
        onResponse: async (result) => {
          if (result.requestId === 'before-done') {
            await firstAcknowledgement.promise
          } else {
            completion.resolve(result)
          }
        }
      })
      await fixture.authenticate()
      fixture.activationReply.resolve()
      await fixture.session.activate(fixture.runtime, fixture.binding)
      fixture.session.launch.onEvent({
        ...IDENTITY,
        kind: 'request',
        request: {
          type: 'request',
          id: 'check',
          operation: 'check',
          requestId: 'before-done',
          waitMs: 0
        }
      })
      expect(await fixture.response).toMatchObject({ ok: true, requestId: 'before-done' })
      fixture.report()
      expectUnsettled(fixture)
      if (cancelled) {
        if (cancelled === 'duplicate') {
          fixture.report()
        } else if (cancelled === 'ack-error') {
          firstAcknowledgement.reject(new Error('Response control acknowledgement lost'))
        } else {
          fixture.session.close()
        }
      }
      firstAcknowledgement.resolve()
      if (cancelled) {
        await fixture.revoked
        await Promise.resolve()
        expectUnsettled(fixture)
      } else {
        expect(
          await Promise.race([
            completion.promise,
            fixture.revoked.then(() => ({ ok: false, reason: 'custody revoked' }))
          ])
        ).toMatchObject({ ok: true, settlement: 'accepted' })
        expect(fixture.receipts()).toEqual([{ state: 'completed' }])
        expect(fixture.db.getTask(fixture.binding.taskId)?.status).toBe('completed')
      }
    }
  )
})
