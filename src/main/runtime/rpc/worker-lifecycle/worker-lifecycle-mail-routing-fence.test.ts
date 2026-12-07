import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'

const PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

describe('worker lifecycle direct mail routing custody', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })

  it('stops routing remaining pages when custody ends during the production page yield', async () => {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Missing test Run')
    }
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? PANE : handle === 'term_coord' ? harness.coordinatorPaneKey : null
    )
    const task = db.createTask({ spec: 'Fence every direct mail routing page' })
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
    const endpoint = createWorkerLifecycleEndpoint(runtime, binding, {
      assertAuthenticated: assertActive,
      assertActive
    })
    const messages = Array.from({ length: 51 }, (_, index) =>
      db.insertMessage({
        runId: activeRunId,
        from: 'term_coord',
        senderPaneKey: harness.coordinatorPaneKey,
        to: binding.terminalHandle,
        type: 'status',
        subject: 'Paged instruction',
        body: `Instruction ${index + 1}`
      })
    )
    const readMail = () => messages.map((message) => db.getMessageById(message.id))
    let atRevocation: ReturnType<typeof readMail> | undefined
    const routePage = db.routeUnreadDirectMessagesToDispatchMailbox.bind(db)
    vi.spyOn(db, 'routeUnreadDirectMessagesToDispatchMailbox').mockImplementationOnce((...args) => {
      const page = routePage(...args)
      expect(page).toMatchObject({ routedCount: 50, hasMore: true })
      // routeAllMailboxPages yields after the committed first page, before requesting the next.
      queueMicrotask(() => {
        nativeActive = false
        atRevocation = readMail()
      })
      return page
    })

    const response = await endpoint.handle(
      { type: 'request', id: 'check', operation: 'check', requestId: 'paged-check', waitMs: 0 },
      new AbortController().signal
    )
    expect(response).toMatchObject({ ok: false, code: 'forbidden' })
    expect(atRevocation).toHaveLength(51)
    expect(readMail()).toEqual(atRevocation)
    expect(
      readMail().filter((message) => message?.to_handle === `dispatch:${binding.dispatchId}`)
    ).toHaveLength(50)
    expect(db.getMessageById(messages[50].id)).toMatchObject({
      to_handle: binding.terminalHandle,
      read: 0,
      delivered_at: null
    })
    expect(
      readMail().every((message) => message?.read === 0 && message.delivered_at === null)
    ).toBe(true)
    expect(
      db.db.prepare('SELECT state FROM mutation_receipts WHERE request_id = ?').all('paged-check')
    ).toEqual([])
    expect(db.getTask(binding.taskId)?.status).toBe('dispatched')
  })
})
