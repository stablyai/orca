import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bindWorkerTerminal,
  keepPaneOpen,
  listWorkerBoundTerminals
} from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { observeTerminalWorkerExit } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

const devPaneKey = 'tab_dev:cccccccc-cccc-4ccc-8ccc-cccccccccccc'

describe('a worker whose unconfirmed stop is settled by its exit', () => {
  let fixture: WorkerReleaseFixture

  afterEach(() => {
    fixture.db.close()
    vi.restoreAllMocks()
  })

  async function unconfirmedStop(userKeeps = false) {
    fixture = createWorkerReleaseFixture()
    const { db, runtime, call } = fixture
    const paneKeyOf = vi.mocked(runtime.parts.records.getTerminalPaneKey).getMockImplementation()!
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_dev' ? devPaneKey : paneKeyOf(handle)
    )
    const worker = await fixture.startWorker()
    bindWorkerTerminal(db, {
      dispatchId: worker.dispatchId,
      terminalHandle: 'term_dev',
      paneKey: devPaneKey,
      role: 'created'
    })
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockResolvedValueOnce({
      handle: 'term_worker',
      tabId: 'tab-worker',
      ptyKilled: false
    })
    await call('orchestration.workerStop', { dispatch: worker.dispatchId })
    expect(db.workerDispatches.getWorkerDispatch(worker.dispatchId)?.state).toBe('stop_unknown')
    if (userKeeps) {
      keepPaneOpen(db, workerPaneKey)
    }
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockClear()
    return worker
  }

  /** The exit settled the stop, but Orca ended before it closed the bound terminals. */
  async function stoppedByExit(userKeeps = false) {
    const worker = await unconfirmedStop(userKeeps)
    const { db, runtime } = fixture
    observeTerminalWorkerExit(
      db,
      runtime.getRuntimeId(),
      {
        handle: 'term_worker',
        paneKey: workerPaneKey,
        processIncarnation: workerIncarnation,
        error: 'worker process exited',
        options: { workerProcessExited: true },
        processExited: true,
        processDeathCertified: true,
        gone: { reason: 'exited', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )
    expect(db.workerDispatches.getWorkerDispatch(worker.dispatchId)?.state).toBe('stopped')
    return worker
  }

  const retry = (worker: { taskId: string; dispatchId: string }) =>
    fixture.call('orchestration.workerStart', {
      task: worker.taskId,
      from: 'term_coord',
      agent: 'codex',
      retryOf: worker.dispatchId
    })

  it.each([
    { userKeeps: false, closed: [['term_dev']], bound: 0 },
    { userKeeps: true, closed: [], bound: 1 }
  ])(
    'the exit closes the terminals bound to it unless the user keeps it open ($userKeeps)',
    async ({ userKeeps, closed, bound }) => {
      const worker = await unconfirmedStop(userKeeps)
      const { db, runtime } = fixture
      const [ptyId = '', incarnationId = ''] = workerIncarnation.split(':')
      const [tabId = '', leafId = ''] = workerPaneKey.split(':')
      runtime.registerPty(ptyId, 'repo::worktree', null, { tabId, leafId, incarnationId })
      runtime.registerPreAllocatedHandleForPty(ptyId, 'term_worker')

      await runtime.onPtyExit(ptyId, 0, incarnationId, { providerExitObserved: true })

      expect(db.workerDispatches.getWorkerDispatch(worker.dispatchId)?.state).toBe('stopped')
      expect(vi.mocked(runtime.parts.tabClose.closeTerminal).mock.calls).toEqual(closed)
      expect(listWorkerBoundTerminals(db, worker.dispatchId)).toHaveLength(bound)
    }
  )

  it.each([
    [
      'worker-release',
      (worker: { dispatchId: string }) =>
        fixture.call('orchestration.workerRelease', { dispatch: worker.dispatchId })
    ],
    ['worker-start --retry-of', retry]
  ])('%s closes the terminals still bound to it', async (_label, act) => {
    const worker = await stoppedByExit()
    await act(worker)
    expect(vi.mocked(fixture.runtime.parts.tabClose.closeTerminal).mock.calls).toEqual([
      ['term_dev']
    ])
    expect(listWorkerBoundTerminals(fixture.db, worker.dispatchId)).toEqual([])
  })

  it('leaves them open while a follow-up continues the worker', async () => {
    const worker = await stoppedByExit()
    const { db, call } = fixture
    const task = db.tasks.createTask({ spec: 'follow-up', runId: fixture.activeRunId })
    db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' },
      followUpOf: worker.dispatchId
    })
    await call('orchestration.workerRelease', { dispatch: worker.dispatchId })
    await retry(worker)
    expect(fixture.runtime.parts.tabClose.closeTerminal).not.toHaveBeenCalled()
    expect(listWorkerBoundTerminals(db, worker.dispatchId)).toHaveLength(1)
  })

  it('a retry leaves them open when the user chose Keep open', async () => {
    const worker = await stoppedByExit(true)
    await retry(worker)
    expect(fixture.runtime.parts.tabClose.closeTerminal).not.toHaveBeenCalled()
    expect(listWorkerBoundTerminals(fixture.db, worker.dispatchId)).toHaveLength(1)
  })
})

it('stopping a worker in a terminal Orca did not create frees it without closing it', async () => {
  const { db, runtime, activeRunId, call } = createWorkerReleaseFixture()
  const start = async () => {
    const task = db.tasks.createTask({ spec: 'reused terminal', runId: activeRunId })
    const receipt: unknown = await call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    if (!isStartReceipt(receipt)) {
      throw new Error('worker start returned no receipt')
    }
    return receipt
  }
  const { dispatchId } = await start()
  await expect(start()).rejects.toMatchObject({ code: 'terminal_busy' })
  db.messages.insertMessage({
    from: 'term_coord',
    to: `dispatch:${dispatchId}`,
    subject: 'never read',
    type: 'status',
    deliveryContract: 'current_delivery'
  })

  await expect(call('orchestration.workerStop', { dispatch: dispatchId })).resolves.toMatchObject({
    state: 'stopped',
    processAction: 'none',
    warning: expect.stringContaining('may still be running')
  })

  expect(runtime.parts.tabClose.closeTerminal).not.toHaveBeenCalled()
  expect(db.workerDispatches.getWorkerDispatch(dispatchId)?.stage).toBe('assignment_settled')
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
    ownership_state: 'external',
    release_state: 'not_requested'
  })
  expect(
    db.db.prepare("SELECT 1 FROM messages WHERE id LIKE 'msg_undelivered_%'").all()
  ).toHaveLength(1)
  await expect(start()).resolves.toMatchObject({ state: 'ready' })
  db.close()
  vi.restoreAllMocks()
})
