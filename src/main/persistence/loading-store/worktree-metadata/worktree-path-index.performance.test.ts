import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { getLocalRepoForRegisteredWorktree } from '../../../ipc/worktrees/local-worktree-runtime-options'
import { getLocalTaskFolderRoots } from '../../../ipc/filesystem/access/local-task-folder-roots'
import { isRecordedLocalRoot } from '../../../ipc/worktrees/removal/registered-worktree-root-match'
import { getRepoForSourceControlAi } from '../../../ipc/filesystem/source-control/filesystem-source-control-ai-targets'
import { catalogIds, local, pathStore } from './worktree-path-index.test-fixture'

it('does not enumerate 1,900 metadata rows again between activity writes and path lookups', async () => {
  const store = pathStore()
  let enumerations = 0
  let reads = 0
  store['state'].worktreeMeta = new Proxy(store.getAllWorktreeMeta(), {
    ownKeys(rows) {
      enumerations++
      return Reflect.ownKeys(rows)
    },
    get(rows, key: string) {
      reads++
      return rows[key]
    }
  })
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
    expect(catalogIds(store, target.id)).toEqual([target.id])
  }
  await lookup()
  expect(enumerations).toBeGreaterThan(0)
  enumerations = 0
  reads = 0
  for (let i = 1; i <= 10; i++) {
    store.setWorktreeMeta(target, { lastActivityAt: i })
    await lookup()
  }
  store.setWorktreeMetaBatch([
    { target, meta: { isUnread: true } },
    { target, meta: { lastActivityAt: 11 } }
  ])
  await lookup()
  expect(enumerations).toBe(0)
  expect(reads).toBeLessThan(200)
})
