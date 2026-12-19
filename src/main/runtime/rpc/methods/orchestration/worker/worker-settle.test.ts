import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { observeTerminalWorkerExit } from '../../../../orchestration/workers/lifecycle/worker-exit-observation'

const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKER_INCARNATION = 'pty-worker:11111111-1111-4111-8111-111111111111'

describe('orchestration.workerSettle', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('only lets the supervising coordinator settle, idempotently, and records worker_done-equivalent state', async () => {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? harness.coordinatorPaneKey : null
    )
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const task = db.createTask({ spec: 'review' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: harness.coordinatorPaneKey },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'external'
    })
    db.markWorkerDispatchReady(dispatch.id)

    await expect(
      harness.call(
        'orchestration.workerSettle',
        {
          dispatch: dispatch.id,
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_other'
        },
        ctx
      )
    ).rejects.toMatchObject({ code: 'consumer_fenced' })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')

    await expect(
      harness.call(
        'orchestration.workerSettle',
        {
          dispatch: dispatch.id,
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_coord'
        },
        ctx
      )
    ).resolves.toMatchObject({
      dispatchId: dispatch.id,
      taskId: task.id,
      outcome: 'succeeded',
      state: 'succeeded',
      alreadySettled: false
    })
    await expect(
      harness.call(
        'orchestration.workerSettle',
        {
          dispatch: dispatch.id,
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_coord'
        },
        ctx
      )
    ).resolves.toMatchObject({ alreadySettled: true })
    observeTerminalWorkerExit(
      db,
      'runtime-1',
      {
        handle: 'term_worker',
        paneKey: WORKER_PANE,
        processIncarnation: WORKER_INCARNATION,
        error: 'Terminal closed by operator request',
        options: { workerProcessExited: true, terminationReason: 'operator_close' },
        processExited: true,
        processDeathCertified: true,
        gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )
    await expect(
      harness.call('orchestration.workerShow', { dispatch: dispatch.id }, ctx)
    ).resolves.toMatchObject({
      dispatch: { status: 'completed' },
      worker: { state: 'succeeded', stage: 'settled' },
      terminalResource: { releaseState: 'released' }
    })
  })
})
