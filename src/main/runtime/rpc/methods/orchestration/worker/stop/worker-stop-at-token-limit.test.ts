import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepPaneOpen } from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import {
  createWorkerReleaseFixture,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'
import { stopWorkerAtTokenLimit } from '../worker-stop'

let fixture: WorkerReleaseFixture
beforeEach(() => {
  fixture = createWorkerReleaseFixture()
})
afterEach(() => {
  fixture.db.close()
  vi.restoreAllMocks()
})

const stateOf = (dispatchId: string) =>
  fixture.db.workerDispatches.getWorkerDispatch(dispatchId)?.state

it('stops a worker the user keeps open, which worker-stop refuses', async () => {
  const { dispatchId } = await fixture.startWorker()
  keepPaneOpen(fixture.db, workerPaneKey)
  await expect(
    fixture.call('orchestration.workerStop', { dispatch: dispatchId })
  ).rejects.toMatchObject({ code: 'terminal_kept_open' })
  await stopWorkerAtTokenLimit(fixture.runtime, dispatchId)
  expect(stateOf(dispatchId)).toBe('stopped')
})

it('tries a helper again when its earlier stop was not proven', async () => {
  const { db, runtime } = fixture
  const helper = await fixture.startWorker()
  const { dispatch: limited } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 4,
    taskSpec: 'limited',
    taskRunId: fixture.activeRunId,
    startOptions: {},
    runtimeEpoch: runtime.getRuntimeId()
  })
  db.workerDispatches.markWorkerDispatchReady(limited.id)
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
    .run(limited.id, helper.dispatchId)
  vi.mocked(runtime.parts.tabClose.closeTerminal).mockResolvedValueOnce({
    handle: 'term_worker',
    tabId: 'tab-worker',
    ptyKilled: false
  })
  await stopWorkerAtTokenLimit(runtime, limited.id)
  expect(stateOf(helper.dispatchId)).toBe('stop_unknown')
  await stopWorkerAtTokenLimit(runtime, limited.id)
  expect(stateOf(helper.dispatchId)).toBe('stopped')
})
