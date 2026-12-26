import { afterEach, expect, it, vi } from 'vitest'
import { settleRestartCutStart } from '../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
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

const cleared = { categories: ['failure'], requiresAction: false }
const stillActionable = { categories: ['failure', 'unverifiable'], requiresAction: true }

function createFailingStartFixture() {
  fixture = createWorkerReleaseFixture()
  const { db, runtime, activeRunId, call } = fixture
  vi.spyOn(runtime, 'showRepo').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the repo's identity and host fields.
    { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 } as never
  )
  vi.spyOn(runtime.parts.workspaceCreation, 'createManagedWorktree').mockRejectedValue(
    new Error('no default base')
  )

  const failStart = async (residualResources: object[] = []) => {
    const task = db.tasks.createTask({ spec: 'fails at worktree_create', runId: activeRunId })
    const receipt = await call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      agent: 'codex',
      worktree: 'new-top-level',
      repo: 'repo',
      name: 'x'
    })
    expect(receipt).toMatchObject({ state: 'failed', residualResources })
    if (!isStartReceipt(receipt)) {
      throw new Error('worker start returned no receipt')
    }
    return { taskId: task.id, dispatchId: receipt.dispatchId }
  }
  const expectProjection = async (dispatchId: string, projection: object) =>
    expect(await call('orchestration.workerList', { run: activeRunId })).toMatchObject({
      workers: expect.arrayContaining([
        expect.objectContaining({ dispatchId, projection: expect.objectContaining(projection) })
      ])
    })
  const expectRow = (dispatchId: string, reason: string, attention: object) =>
    expectProjection(dispatchId, { liveness: { verdict: 'unverifiable', reason }, attention })
  const startingDispatch = (spec: string) =>
    db.workerStarts.createStartingWorkerDispatch({
      taskId: db.tasks.createTask({ spec, runId: activeRunId }).id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: 4,
      runtimeEpoch: 'earlier-runtime'
    }).dispatch.id
  return {
    db,
    runtime,
    call,
    activeRunId,
    failStart,
    expectProjection,
    expectRow,
    startingDispatch
  }
}

it('clears requiresAction only for a failed start that left nothing behind', async () => {
  const { db, failStart, expectRow, startingDispatch } = createFailingStartFixture()

  const clean = await failStart()
  await expectRow(clean.dispatchId, 'never_attached', cleared)

  db.decisionGates.createGate({ taskId: clean.taskId, question: 'Retry elsewhere?' })
  await expectRow(clean.dispatchId, 'never_attached', {
    categories: ['approval', 'failure'],
    requiresAction: true
  })

  const leftWorktree = await failStart()
  db.workerStages.recordWorkerStage({
    dispatchId: leftWorktree.dispatchId,
    stage: 'worktree_create',
    residualResources: [{ kind: 'worktree', id: 'repo::/wt/left' }]
  })
  await expectRow(leftWorktree.dispatchId, 'missing_status', stillActionable)

  const leftTerminal = await failStart()
  db.workerStages.recordWorkerStage({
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

  const unknown = startingDispatch('unknown start')
  db.workerDispatches.markWorkerStartUnknown(unknown, 'worktree_create', 'connection lost')
  await expectRow(unknown, 'missing_status', {
    categories: ['unverifiable'],
    requiresAction: true
  })
})

it('stays clear after the failed start is released', async () => {
  const { call, failStart, expectProjection } = createFailingStartFixture()
  const { dispatchId } = await failStart()

  await call('orchestration.workerRelease', { dispatch: dispatchId })

  await expectProjection(dispatchId, {
    liveness: { verdict: 'exited', source: 'execution_host' },
    attention: cleared
  })
})

it.each(['accepted', 'worktree_creating', 'terminal_creating'])(
  'keeps requiring action for a start a restart cut at %s',
  async (stage) => {
    const { db, runtime, expectRow, startingDispatch } = createFailingStartFixture()
    const dispatchId = startingDispatch(`cut at ${stage}`)
    db.workerStages.recordWorkerStage({ dispatchId, stage })

    expect(settleRestartCutStart(db, dispatchId, runtime)).toMatchObject({ state: 'failed', stage })

    await expectRow(dispatchId, 'missing_status', stillActionable)
  }
)

it('records the workspace a failed creation left, and keeps requiring action', async () => {
  const { runtime, failStart, expectRow } = createFailingStartFixture()
  vi.mocked(runtime.parts.workspaceCreation.createManagedWorktree).mockImplementation(
    async (request) => {
      request.onWorkspaceCreated?.('repo::/wt/left')
      throw new Error('setup preparation failed')
    }
  )

  const { dispatchId } = await failStart([
    { kind: 'worktree', action: 'created_top_level', id: 'repo::/wt/left' }
  ])

  await expectRow(dispatchId, 'missing_status', stillActionable)
})

it('keeps requiring action when a creation left a checkout it never registered', async () => {
  const { runtime, failStart, expectRow } = createFailingStartFixture()
  vi.mocked(runtime.parts.workspaceCreation.createManagedWorktree).mockImplementation(
    async (request) => {
      request.onUnregisteredCheckoutLeft?.('repo::/wt/partial')
      throw new Error('git worktree add timed out')
    }
  )

  const { dispatchId } = await failStart([
    { kind: 'worktree', action: 'created_top_level', id: 'repo::/wt/partial' }
  ])

  await expectRow(dispatchId, 'missing_status', stillActionable)
})

it('keeps requiring action when a terminal step failed in an existing workspace', async () => {
  const { db, runtime, call, activeRunId, expectRow } = createFailingStartFixture()
  vi.mocked(runtime.parts.launches.createTerminal).mockRejectedValue(
    new Error('stable_pane_required')
  )
  const task = db.tasks.createTask({ spec: 'fails at terminal_create', runId: activeRunId })

  const receipt = await call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    agent: 'codex'
  })

  expect(receipt).toMatchObject({ state: 'failed', failedStage: 'terminal_create' })
  if (!isStartReceipt(receipt)) {
    throw new Error('worker start returned no receipt')
  }
  await expectRow(receipt.dispatchId, 'missing_status', stillActionable)
})
