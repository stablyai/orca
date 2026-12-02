import { afterEach, expect, it, vi } from 'vitest'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import type { WorkerCapacityLimits } from '../../../../../../../shared/orchestration/workers/worker-capacity'

afterEach(() => {
  vi.restoreAllMocks()
})

function hostWithLimit(limits: WorkerCapacityLimits | null) {
  const fixture = createWorkerReleaseFixture()
  vi.spyOn(fixture.runtime, 'getOrchestrationWorkerCapacity').mockReturnValue(limits)
  vi.spyOn(fixture.runtime, 'showRepo').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only the repo's id and kind.
    { id: 'repo', path: '/work/repo', kind: 'git' } as never
  )
  vi.spyOn(fixture.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace and repo ids.
    { id: 'repo::worktree', repoId: 'repo' } as never
  )
  const createWorktree = vi.spyOn(fixture.runtime, 'createManagedWorktree')
  return { ...fixture, createWorktree }
}

function dispatchCount(db: ReturnType<typeof createWorkerReleaseFixture>['db']): unknown {
  return db.db.prepare('SELECT count(*) AS n FROM dispatch_contexts').get()
}

it('refuses a start past the host limit before any worktree, terminal or Dispatch exists', async () => {
  const { db, runtime, call, startWorker, createWorktree } = hostWithLimit({
    maxLive: 1,
    perRepo: {}
  })
  await startWorker()
  const before = dispatchCount(db)
  const runsBefore = db.db.prepare('SELECT count(*) AS n FROM runs').get()
  vi.mocked(runtime.createTerminal).mockClear()

  const refused = await call('orchestration.workerStart', {
    spec: 'one more',
    from: 'term_coord',
    agent: 'codex',
    worktree: 'new-top-level',
    repo: 'repo'
  }).catch((error: unknown) => error)

  expect(refused).toMatchObject({
    code: 'capacity_exceeded',
    data: { effectsApplied: false, live: 1, maxLive: 1, repo: { id: 'repo', live: 1, max: null } }
  })
  expect(createWorktree).not.toHaveBeenCalled()
  expect(runtime.createTerminal).not.toHaveBeenCalled()
  expect(dispatchCount(db)).toEqual(before)
  expect(db.db.prepare('SELECT count(*) AS n FROM runs').get()).toEqual(runsBefore)
  db.close()
})

it("refuses past a project's own limit while the host has places left", async () => {
  const { db, activeRunId, call, startWorker } = hostWithLimit({
    maxLive: 5,
    perRepo: { repo: 1 }
  })
  await startWorker()
  const task = db.createTask({ spec: 'second in repo', runId: activeRunId })
  await expect(
    call('orchestration.workerStart', { task: task.id, from: 'term_coord', agent: 'codex' })
  ).rejects.toMatchObject({
    code: 'capacity_exceeded',
    data: { live: 1, maxLive: 5, repo: { id: 'repo', live: 1, max: 1 } }
  })
  db.close()
})

it('lets two simultaneous starts take only the places the limit has', async () => {
  const { db, activeRunId, call } = hostWithLimit({ maxLive: 1, perRepo: {} })
  const start = (spec: string) =>
    call('orchestration.workerStart', {
      task: db.createTask({ spec, runId: activeRunId }).id,
      from: 'term_coord',
      agent: 'codex'
    })
  const results = await Promise.allSettled([start('first'), start('second')])

  const started = results.filter((r) => r.status === 'fulfilled' && isStartReceipt(r.value))
  const refused = results.filter(
    (r) => r.status === 'rejected' && Object(r.reason).code === 'capacity_exceeded'
  )
  expect(started).toHaveLength(1)
  expect(refused).toHaveLength(1)
  expect(dispatchCount(db)).toEqual({ n: 1 })
  db.close()
})

it('starts exactly as before when the host has no limit, without reading the project', async () => {
  const { db, runtime, activeRunId, startWorker } = hostWithLimit(null)
  for (const spec of ['a', 'b', 'c']) {
    const id = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: spec,
      taskRunId: activeRunId,
      runtimeEpoch: runtime.getRuntimeId(),
      startOptions: {}
    }).dispatch.id
    db.markWorkerDispatchReady(id)
  }
  await startWorker()
  expect(runtime.showRepo).not.toHaveBeenCalled()
  const options = db.db.prepare('SELECT start_options FROM worker_dispatches').all()
  expect(options).toHaveLength(4)
  expect(JSON.stringify(options)).not.toContain('capacityRepoId')
  db.close()
})
