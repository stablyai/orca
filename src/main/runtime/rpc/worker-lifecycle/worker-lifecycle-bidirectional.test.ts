import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../dispatcher'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'
import { createWorkerLifecycleGrant } from './worker-lifecycle-grant'

const PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OTHER_PANE = 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const CHECK = {
  type: 'request',
  id: 'check',
  operation: 'check',
  requestId: 'check-1',
  waitMs: 0
} as const

describe('limited heartbeat and bidirectional mailbox authority', () => {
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
    const panes = new Map([
      ['term_coord', harness.coordinatorPaneKey],
      ['term_worker', PANE],
      ['term_other', OTHER_PANE]
    ])
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) => panes.get(handle) ?? null)
    const start = (handle: string, paneKey: string) => {
      const task = db.createTask({ spec: `Bound communication for ${handle}` })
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
        paneKey,
        processIncarnation: `runtime_test:${handle}:1`,
        runtimeEpoch: runtime.getRuntimeId()
      }
      db.prepareStartingWorkerAuthority({
        dispatchId: binding.dispatchId,
        handle,
        paneKey,
        processIncarnation: binding.processIncarnation,
        worktreeId: 'repo::workers',
        effects: [],
        setupState: 'not_applicable',
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        terminalOwnership: 'created'
      })
      db.markWorkerDispatchReady(binding.dispatchId)
      return binding
    }
    const binding = start('term_worker', PANE)
    const other = start('term_other', OTHER_PANE)
    const native = { assertAuthenticated() {}, assertActive() {} }
    const endpoint = createWorkerLifecycleEndpoint(runtime, binding, native)
    const mail = (to: string, body = 'Continue with the assigned task.') =>
      db.insertMessage({
        runId: activeRunId,
        from: 'term_coord',
        senderPaneKey: harness.coordinatorPaneKey,
        to,
        type: 'status',
        subject: 'Instruction',
        body,
        payload: '{"hostOnly":"not-for-worker"}'
      })
    return {
      db,
      runtime,
      binding,
      other,
      endpoint,
      mail,
      address: `dispatch:${binding.dispatchId}`,
      receipts: (requestId: string) =>
        db.db.prepare('SELECT state FROM mutation_receipts WHERE request_id = ?').all(requestId),
      deliveryStates: () =>
        db.db
          .prepare('SELECT status FROM deliveries WHERE mailbox_handle = ?')
          .all(`dispatch:${binding.dispatchId}`)
    }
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

  it('records host freshness without settlement and rate-limits only new heartbeat identities', async () => {
    const f = setup()
    let now = 1_000
    const grant = createWorkerLifecycleGrant(f.runtime, f.binding, {
      now: () => now,
      assertNativeActive() {}
    })
    const send = async (requestId: string) => {
      const prepared = grant.prepare({ id: requestId, operation: 'heartbeat', requestId })
      return new RpcDispatcher({
        runtime: f.runtime,
        methods: ORCHESTRATION_METHODS,
        callerScope: prepared.scope
      }).dispatch(prepared.request)
    }
    expect(await send('beat-1')).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'heartbeat_recorded' } }
    })
    const first = f.db.getDispatchContextById(f.binding.dispatchId)
    expect(first).toMatchObject({
      status: 'dispatched',
      completed_at: null,
      last_heartbeat_at: expect.any(String)
    })
    const beats = () =>
      f.db.db.prepare("SELECT id, created_at FROM messages WHERE type = 'heartbeat'").all()
    const recorded = beats()
    expect(recorded).toHaveLength(1)
    now += 1
    expect(await send('beat-1')).toMatchObject({
      ok: true,
      result: { mutation: { replayed: true } }
    })
    expect(beats()).toEqual(recorded)
    expect(f.db.getDispatchContextById(f.binding.dispatchId)).toEqual(first)
    await expect(send('beat-too-soon')).rejects.toMatchObject({ code: 'rate_limited' })
    expect(f.receipts('beat-too-soon')).toEqual([])
    now += 30_000
    expect(await send('beat-2')).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'heartbeat_recorded' } }
    })
    expect(beats()).toHaveLength(2)
    expect(f.db.getTask(f.binding.taskId)?.status).toBe('dispatched')
    expect(f.db.getWorkerDispatch(f.binding.dispatchId)?.state).toBe('ready')
    expect(f.db.getDispatchContextById(f.other.dispatchId)?.last_heartbeat_at).toBeNull()
  })

  it('consumes only its dispatch mail and projects no payload or host identity', async () => {
    const f = setup()
    const own = f.mail(f.address)
    const other = f.mail(`dispatch:${f.other.dispatchId}`)
    const run = f.mail(`run:${f.binding.runId}`)
    const response = await f.endpoint.handle(CHECK, new AbortController().signal)
    expect(response).toMatchObject({
      ok: true,
      operation: 'check',
      requestId: CHECK.requestId,
      count: 1,
      deliveryAcknowledged: true,
      timedOut: false,
      cancelled: false,
      connectionLost: false
    })
    expect(response.messages).toEqual([
      {
        id: own.id,
        type: 'status',
        subject: 'Instruction',
        body: own.body,
        threadId: null,
        createdAt: expect.any(String)
      }
    ])
    expect(f.db.getMessageById(own.id)?.read).toBe(1)
    expect(f.db.getMessageById(other.id)?.read).toBe(0)
    expect(f.db.getMessageById(run.id)?.read).toBe(0)
    expect(f.deliveryStates()).toEqual([{ status: 'acknowledged' }])
    expect(f.receipts(CHECK.requestId)).toEqual([{ state: 'completed' }])
  })

  it('delivers an explicit omission for oversized mail while preserving its original and later mail', async () => {
    const f = setup()
    const own = f.mail(f.address, '語'.repeat(17_000))
    const later = f.mail(f.address, 'Continue after the large message.')
    const response = await f.endpoint.handle(CHECK, new AbortController().signal)
    expect(response).toMatchObject({
      ok: true,
      count: 2,
      messages: [
        {
          id: own.id,
          contentOmitted: true,
          originalBytes: expect.any(Number),
          body: expect.stringContaining('Coordinator')
        },
        { id: later.id, body: later.body }
      ]
    })
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(48 * 1024)
    expect(f.db.getMessageById(own.id)).toMatchObject({ read: 1, body: own.body })
    expect(f.db.getMessageById(later.id)?.read).toBe(1)
    expect(f.receipts(CHECK.requestId)).toEqual([{ state: 'completed' }])
  })

  it.each([false, true])(
    'consumes only the byte-bounded prefix, including outstanding=%s',
    async (outstanding) => {
      const f = setup()
      const messages = Array.from({ length: 4 }, (_, index) =>
        f.mail(f.address, `${index}:${'a'.repeat(13_000)}`)
      )
      if (outstanding) {
        f.db.getOrCreateMailboxDelivery({
          runId: f.binding.runId,
          mailboxHandle: f.address,
          consumerGeneration: f.db.getDispatchContextById(f.binding.dispatchId)!
            .consumer_generation,
          consumerSource: 'dispatch'
        })
      }
      const response = await f.endpoint.handle(CHECK, new AbortController().signal)
      expect(response).toMatchObject({
        ok: true,
        count: 3,
        messages: messages.slice(0, 3).map((message) => ({ id: message.id, body: message.body }))
      })
      expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(48 * 1024)
      expect(f.db.getMessageById(messages[3].id)?.read).toBe(0)
      expect(
        await f.endpoint.handle(
          { ...CHECK, id: 'next', requestId: 'next' },
          new AbortController().signal
        )
      ).toMatchObject({
        ok: true,
        count: 1,
        messages: [{ id: messages[3].id, body: messages[3].body }]
      })
    }
  )

  it('leaves late mail unread when a waiting check is cancelled', async () => {
    const f = setup()
    const waiting = observeWait(f.runtime)
    const controller = new AbortController()
    const pending = f.endpoint.handle({ ...CHECK, waitMs: 60_000 }, controller.signal)
    try {
      await Promise.race([
        waiting,
        pending.then(() => {
          throw new Error('Check ended before waiting')
        })
      ])
      const late = f.mail(f.address)
      controller.abort()
      const response = await pending
      expect(response).toMatchObject({
        ok: true,
        operation: 'check',
        messages: [],
        cancelled: true,
        connectionLost: true
      })
      expect(f.receipts(CHECK.requestId)).toEqual([{ state: 'completed' }])
      expect(f.db.getMessageById(late.id)).toMatchObject({ read: 0, delivered_at: null })
      expect(f.deliveryStates()).not.toContainEqual({ status: 'acknowledged' })
    } finally {
      controller.abort()
      await pending
    }
  })

  it('leaves late mail unread when the waiting worker process is replaced', async () => {
    const f = setup()
    const waiting = observeWait(f.runtime)
    const controller = new AbortController()
    const pending = f.endpoint.handle({ ...CHECK, waitMs: 60_000 }, controller.signal)
    try {
      await Promise.race([
        waiting,
        pending.then(() => {
          throw new Error('Check ended before waiting')
        })
      ])
      const late = f.mail(f.address)
      vi.mocked(f.runtime.getTerminalProcessIncarnation).mockReturnValue('replacement-process')
      f.runtime.notifyMessageWaiters(f.address)
      expect(await pending).toMatchObject({
        ok: false,
        code: expect.stringMatching(/^(forbidden|consumer_fenced)$/)
      })
      expect(f.db.getMessageById(late.id)).toMatchObject({ read: 0, delivered_at: null })
      expect(f.deliveryStates()).not.toContainEqual({ status: 'acknowledged' })
    } finally {
      controller.abort()
      await pending
    }
  })

  it('refuses coordinator Run fallback before reading any mailbox', async () => {
    const f = setup()
    const run = f.db.createRun({
      objective: 'Coordinator-only Run',
      coordinatorHandle: f.binding.terminalHandle,
      coordinatorPaneKey: PANE
    })
    const runMail = f.db.insertMessage({
      runId: run.id,
      from: 'term_coord',
      to: `run:${run.id}`,
      type: 'status',
      subject: 'Private coordinator mail',
      body: 'Not a worker mailbox'
    })
    const own = f.mail(f.address)
    expect(await f.endpoint.handle(CHECK, new AbortController().signal)).toMatchObject({
      ok: false,
      code: expect.stringMatching(/^(forbidden|consumer_fenced)$/)
    })
    expect(f.db.getMessageById(runMail.id)?.read).toBe(0)
    expect(f.db.getMessageById(own.id)?.read).toBe(0)
    expect(f.deliveryStates()).not.toContainEqual({ status: 'acknowledged' })
  })

  it('refuses a coordinator binding acquired while its dispatch check was waiting', async () => {
    const f = setup()
    const waiting = observeWait(f.runtime)
    const controller = new AbortController()
    const pending = f.endpoint.handle({ ...CHECK, waitMs: 60_000 }, controller.signal)
    try {
      await Promise.race([
        waiting,
        pending.then(() => {
          throw new Error('Check ended before waiting')
        })
      ])
      const run = f.db.createRun({
        objective: 'Coordinator-only Run',
        coordinatorHandle: f.binding.terminalHandle,
        coordinatorPaneKey: PANE
      })
      const runMail = f.db.insertMessage({
        runId: run.id,
        from: 'term_coord',
        to: `run:${run.id}`,
        type: 'status',
        subject: 'Private coordinator mail',
        body: 'Not a worker mailbox'
      })
      const own = f.mail(f.address)
      f.runtime.notifyMessageWaiters(f.address)
      expect(await pending).toMatchObject({
        ok: false,
        code: expect.stringMatching(/^(forbidden|consumer_fenced)$/)
      })
      expect(f.db.getMessageById(runMail.id)?.read).toBe(0)
      expect(f.db.getMessageById(own.id)?.read).toBe(0)
      expect(f.deliveryStates()).not.toContainEqual({ status: 'acknowledged' })
    } finally {
      controller.abort()
      await pending
    }
  })
})
