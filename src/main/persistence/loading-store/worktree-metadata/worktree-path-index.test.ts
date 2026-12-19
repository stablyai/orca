import { resolve } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getLocalRepoForRegisteredWorktree } from '../../../ipc/worktrees/local-worktree-runtime-options'
import { getLocalTaskFolderRoots } from '../../../ipc/filesystem/access/local-task-folder-roots'
import { isRecordedLocalRoot } from '../../../ipc/worktrees/removal/registered-worktree-root-match'
import { getRepoForSourceControlAi } from '../../../ipc/filesystem/source-control/filesystem-source-control-ai-targets'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'
import { catalogIds, local, pathStore } from './worktree-path-index.test-fixture'
import { loadNoWslMoves } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  getIndexedCatalogWorktreeIds,
  getIndexedWorktreeRepoIdsByComparableLocalPath
} from './worktree-meta-structure-index'

// Startup loads the move journal and record before any repo removal can run.
let unloadNoWslMoves: () => void
beforeAll(() => {
  unloadNoWslMoves = loadNoWslMoves()
})
afterAll(() => unloadNoWslMoves())
it('publishes current path membership and roots to synchronous observers across moves and removal', () => {
  const store = pathStore()
  const old = local('r::/old')
  const next = local('r::/new')
  const first = resolve('/one')
  const second = resolve('/two')
  const snapshot = () => [
    getLocalRepoForRegisteredWorktree(store, '/old', '/old')?.id,
    getLocalRepoForRegisteredWorktree(store, '/new', '/new')?.id,
    getLocalTaskFolderRoots(store),
    isRecordedLocalRoot(first, [], store),
    catalogIds(store, 'r::/')
  ]
  const initial = snapshot()
  expect(initial).toEqual([undefined, undefined, [], false, ['r::/']])
  const seen: unknown[] = []
  store.onStateWritten((domains) => {
    if (domains?.includes('worktreeMeta')) {
      seen.push(snapshot())
    }
  })
  store.setWorktreeMeta(old, { taskFolderRoot: first })
  const paths = getIndexedWorktreeRepoIdsByComparableLocalPath(
    store.getAllWorktreeMeta(),
    resolve('/old')
  )
  store.setWorktreeMeta(old, { taskFolderRoot: second })
  expect(
    getIndexedWorktreeRepoIdsByComparableLocalPath(store.getAllWorktreeMeta(), resolve('/old'))
  ).toBe(paths)
  store.migrateWorktreeIdentity(old, next.id)
  store.removeWorktreeMeta(next)
  expect(seen).toEqual([
    ['r', undefined, [first], true, [old.id, 'r::/']],
    ['r', undefined, [second], false, [old.id, 'r::/']],
    [undefined, 'r', [second], false, [next.id, 'r::/']],
    initial
  ])
})

it('drops legacy roots claimed by another host on both read and write migration', () => {
  const store = pathStore()
  const meta = store.getAllWorktreeMeta()
  meta['r::/a'] = mergeWorktreeMetaForWrite(undefined, { taskFolderRoot: '/one' })
  meta['r::/b'] = mergeWorktreeMetaForWrite(undefined, { taskFolderRoot: '/two' })
  expect(getLocalTaskFolderRoots(store)).toEqual([resolve('/one'), resolve('/two')])
  store.setWorktreeMeta(hostWorktreeTarget({ id: 'r::/a', hostId: 'ssh:server' }), {
    lastActivityAt: 2
  })
  expect(getLocalTaskFolderRoots(store)).toEqual([resolve('/two')])
  store.getWorktreeMetaForHost('r::/b', 'ssh:server')
  expect(getLocalTaskFolderRoots(store)).toEqual([])
})

it('exposes a partially applied batch and a refused row migration before metadata listeners run', () => {
  const store = pathStore()
  const id = 'r::/legacy'
  store.getAllWorktreeMeta()[id] = {
    ...mergeWorktreeMetaForWrite(undefined, { taskFolderRoot: '/old' }),
    instanceId: undefined
  }
  store['state'].worktreeIdentityAliases = { [`ssh:server|${id}`]: ['first', 'second'] }
  const snapshot = () => [
    getLocalTaskFolderRoots(store),
    getLocalRepoForRegisteredWorktree(store, '/new', '/new')?.id,
    catalogIds(store, 'r::/')
  ]
  expect(snapshot()).toEqual([[resolve('/old')], undefined, [id, 'r::/']])
  const seen: unknown[] = []
  store.onWorktreeMetaWritten(() => seen.push(snapshot()))
  expect(() =>
    store.setWorktreeMetaBatch([
      { target: local('r::/new'), meta: { taskFolderRoot: '/new' } },
      { target: hostWorktreeTarget({ id, hostId: 'ssh:server' }), meta: { lastActivityAt: 2 } }
    ])
  ).toThrow(/ambiguous/)
  const current = [[resolve('/new')], 'r', [id, 'r::/new', 'r::/']]
  expect(seen).toEqual([current, current])
  expect(snapshot()).toEqual(current)
})

it('keeps platform spelling and cwd in sync with the local comparison key', () => {
  const store = pathStore()
  store.setWorktreeMeta(local('r::/Café'), {})
  store.setWorktreeMeta(local('r::relative'), {})
  const find = (path: string) => getLocalRepoForRegisteredWorktree(store, path, path)?.id
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(find('/Cafe\u0301')).toBe('r')
    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(find('/Cafe\u0301')).toBeUndefined()
    expect(find('/café')).toBeUndefined()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    expect(find('/café')).toBe('r')
    const before = resolve('relative')
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(resolve('/other'))
    expect(find(before)).toBeUndefined()
    expect(find('relative')).toBe('r')
    cwd.mockRestore()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    vi.restoreAllMocks()
  }
})

it('preserves raw catalog order, path boundaries, host scope and duplicate roots with or without tracking', async () => {
  const store = pathStore()
  const duplicate = 'r::/a/b::workspace:12345678-1234-1234-1234-123456789012'
  const root = resolve('/a/b')
  for (const id of [
    'r::/a/b/c',
    'r::/a/bb',
    'r::/a',
    'r::',
    'ssh:server|r::/a/b',
    duplicate,
    'remote::/a/b/',
    'r::/a/b',
    'odd'
  ]) {
    store.setWorktreeMeta(local(id), {
      taskFolderRoot: id === 'odd' || id === 'r::/a/b' ? root : 'relative'
    })
  }
  const verify = async () => {
    expect(catalogIds(store, 'r::/a/b')).toEqual(['r::/a/b/c', 'r::/a', duplicate, 'r::/a/b'])
    expect(catalogIds(store, 'folder')).toEqual(['folder'])
    expect(catalogIds(store, 'r::/a/b/d')).toEqual(['r::/a', duplicate, 'r::/a/b', 'r::/a/b/d'])
    expect(getLocalTaskFolderRoots(store)).toEqual([root, root])
    expect(isRecordedLocalRoot(root, [], store)).toBe(true)
    expect(getLocalRepoForRegisteredWorktree(store, '/other', root)?.id).toBe('r')
    expect(
      (await getRepoForSourceControlAi(store, { repoId: 'r', worktreePath: '/a/b' }))?.id
    ).toBe('r')
    const remote = { repoId: 'remote', connectionId: 'server' }
    expect(
      (await getRepoForSourceControlAi(store, { ...remote, worktreePath: '/a/b\\' }))?.id
    ).toBe('remote')
    expect(await getRepoForSourceControlAi(store, { ...remote, worktreePath: '/A/b' })).toBeNull()
  }
  await verify()
  const untracked = { ...store.getAllWorktreeMeta() }
  vi.spyOn(store, 'getAllWorktreeMeta').mockReturnValue(untracked)
  await verify()
  delete untracked['r::/a/b']
  expect(getLocalRepoForRegisteredWorktree(store, '/other', root)).toBeUndefined()
  expect(getLocalTaskFolderRoots(store)).toEqual([root])
})

it.each(['worktree removal', 'project removal', 'adoption'])(
  'forgets a deleted path immediately during %s',
  (operation) => {
    const target = local('r::/old')
    const store = pathStore()
    const root = resolve('/one')
    store.setWorktreeMeta(target, { taskFolderRoot: root })
    const snapshot = () => ({
      roots: getLocalTaskFolderRoots(store),
      recorded: isRecordedLocalRoot(root, [], store),
      owner: getLocalRepoForRegisteredWorktree(store, '/old', '/old')?.id,
      catalog: getIndexedCatalogWorktreeIds(store.getAllWorktreeMeta(), {
        repoId: 'r',
        worktreePath: '/'
      })
    })
    expect(snapshot()).toEqual({ roots: [root], recorded: true, owner: 'r', catalog: [target.id] })
    const empty = { roots: [], recorded: false, owner: undefined, catalog: [] }
    if (operation === 'adoption') {
      expect(
        store.adoptWorktreeIdentity(local('r::/missing'), target.id, {
          replaceDestinationMeta: true
        })
      ).toBe(true)
    } else {
      store['state'].workspaceSession = {
        ...store.getWorkspaceSession(),
        activeWorktreeId: target.id
      }
      const seen: ReturnType<typeof snapshot>[] = []
      store.onWorkspaceSessionWritten(() => seen.push(snapshot()))
      if (operation === 'worktree removal') {
        store.removeWorktreeMeta(target)
      } else {
        store.removeProjectForHost({ id: 'r', executionHostId: 'local' })
      }
      expect(seen).toEqual([empty])
    }
    expect(snapshot()).toEqual(empty)
  }
)
