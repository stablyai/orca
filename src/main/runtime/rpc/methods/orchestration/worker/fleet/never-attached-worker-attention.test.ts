import { afterEach, expect, it, vi } from 'vitest'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

let fixture: WorkerReleaseFixture | undefined

afterEach(() => {
  fixture?.db.close()
  fixture = undefined
  vi.restoreAllMocks()
})

it('clears requiresAction only for a failed start that left nothing behind', async () => {
  fixture = createWorkerReleaseFixture()
  const { db, runtime, activeRunId, call } = fixture
  vi.spyOn(runtime, 'showRepo').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the repo's identity and host fields.
    { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 } as never
  )
  vi.spyOn(runtime, 'createManagedWorktree').mockRejectedValue(new Error('no default base'))

  const failStart = async () => {
    const task = db.createTask({ spec: 'fails at worktree_create', runId: activeRunId })
    const receipt = await call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      agent: 'codex',
      worktree: 'new-top-level',
      repo: 'repo',
      name: 'x'
    })
    expect(receipt).toMatchObject({ state: 'failed', residualResources: [] })
    if (!isStartReceipt(receipt)) {
      throw new Error('worker start returned no receipt')
    }
    return { taskId: task.id, dispatchId: receipt.dispatchId }
  }
  const expectRow = async (dispatchId: string, reason: string, attention: object) =>
    expect(await call('orchestration.workerList', { run: activeRunId })).toMatchObject({
      workers: expect.arrayContaining([
        expect.objectContaining({
          dispatchId,
          projection: expect.objectContaining({
            liveness: { verdict: 'unverifiable', reason },
            attention
          })
        })
      ])
    })
  const stillActionable = { categories: ['failure', 'unverifiable'], requiresAction: true }

  const clean = await failStart()
  await expectRow(clean.dispatchId, 'never_attached', {
    categories: ['failure'],
    requiresAction: false
  })

  db.createGate({ taskId: clean.taskId, question: 'Retry elsewhere?' })
  await expectRow(clean.dispatchId, 'never_attached', {
    categories: ['approval', 'failure'],
    requiresAction: true
  })

  const leftWorktree = await failStart()
  db.recordWorkerStage({
    dispatchId: leftWorktree.dispatchId,
    stage: 'worktree_create',
    residualResources: [{ kind: 'worktree', id: 'repo::/wt/left' }]
  })
  await expectRow(leftWorktree.dispatchId, 'missing_status', stillActionable)

  const leftTerminal = await failStart()
  db.recordWorkerStage({
    dispatchId: leftTerminal.dispatchId,
    stage: 'worktree_create',
    terminalHandle: 'term_left'
  })
  await expectRow(leftTerminal.dispatchId, 'missing_status', stillActionable)

  const paired = await failStart()
  db.db
    .prepare(
      "INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint) VALUES (?, 'env-1', 'Server', 'peer-1')"
    )
    .run(paired.dispatchId)
  await expectRow(paired.dispatchId, 'missing_status', stillActionable)

  const unknownTask = db.createTask({ spec: 'unknown start', runId: activeRunId })
  const { dispatch: unknown } = db.createStartingWorkerDispatch({
    taskId: unknownTask.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 4
  })
  db.markWorkerStartUnknown(unknown.id, 'worktree_create', 'connection lost')
  await expectRow(unknown.id, 'missing_status', {
    categories: ['unverifiable'],
    requiresAction: true
  })
})
