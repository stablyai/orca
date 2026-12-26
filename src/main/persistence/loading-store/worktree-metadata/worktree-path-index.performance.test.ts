import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as worktreeIds from '../../../../shared/worktree/id'
import { getLocalRepoForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import { getLocalTaskFolderRoots } from '../../../ipc/filesystem/access/local-task-folder-roots'
import { isRecordedLocalRoot } from '../../../workspaces/authorized-roots/registered-worktree-root-match'
import { getRepoForSourceControlAi } from '../../../ipc/filesystem/source-control/filesystem-source-control-ai-targets'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { local, pathStore } from './worktree-path-index.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// PR #70266: activity writes between workspace switches must not trigger full metadata scans.
it('does not enumerate 1,900 metadata rows again between activity writes and path lookups', async () => {
  vi.useFakeTimers()
  const store = pathStore()
  const path = resolve('/work/1899')
  const target = local(`r::${path}`)
  store.setWorktreeMetaBatch([
    ...Array.from({ length: 1898 }, (_, i) => ({
      target: local(`r::${resolve('/work', String(i))}`),
      meta: {}
    })),
    { target: local('remote::/checkout/'), meta: {} },
    { target, meta: { taskFolderRoot: path } }
  ])
  const runtime = new OrcaRuntimeService(store)
  async function lookup() {
    expect(getLocalRepoForRegisteredWorktree(store, path, path)?.id).toBe('r')
    expect(getLocalTaskFolderRoots(store)).toEqual([path])
    expect(isRecordedLocalRoot(path, [], store)).toBe(true)
    expect((await getRepoForSourceControlAi(store, { repoId: 'r', worktreePath: path }))?.id).toBe(
      'r'
    )
    expect(
      (
        await getRepoForSourceControlAi(store, {
          repoId: 'remote',
          connectionId: 'server',
          worktreePath: '/checkout'
        })
      )?.id
    ).toBe('remote')
    await runtime.listTerminals(`id:${target.id}`)
  }
  const metadata = store.getAllWorktreeMeta()
  const keys = vi.spyOn(Object, 'keys')
  const values = vi.spyOn(Object, 'values')
  const entries = vi.spyOn(Object, 'entries')
  const split = vi.spyOn(worktreeIds, 'splitWorktreeId')
  const splitForFilesystem = vi.spyOn(worktreeIds, 'splitWorktreeIdForFilesystem')
  const enumerations = () =>
    [keys, values, entries].reduce(
      (count, spy) => count + spy.mock.calls.filter(([record]) => record === metadata).length,
      0
    )
  await lookup()
  expect(enumerations()).toBeGreaterThan(0)
  // Confirm the explicit listing reached the cold catalog before measuring warm reads.
  const unrelated = `r::${resolve('/work', '0')}`
  expect(splitForFilesystem).toHaveBeenCalledWith(unrelated)
  vi.clearAllMocks()
  for (let i = 1; i <= 10; i++) {
    store.setWorktreeMeta(target, { lastActivityAt: i })
    await lookup()
  }
  store.setWorktreeMetaBatch([
    { target, meta: { isUnread: true } },
    { target, meta: { lastActivityAt: 11 } }
  ])
  await lookup()
  expect(store.getAllWorktreeMeta()).toBe(metadata)
  expect(enumerations()).toBe(0)
  // The original for-in scans also parsed every ID without calling Object.keys.
  expect(splitForFilesystem).not.toHaveBeenCalledWith(unrelated)
  expect(splitForFilesystem.mock.calls.length).toBeLessThan(100)
  expect(split.mock.calls.length).toBeLessThan(100)
})
