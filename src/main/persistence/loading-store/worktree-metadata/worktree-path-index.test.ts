import { resolve } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getLocalRepoForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import { getLocalTaskFolderRoots } from '../../../ipc/filesystem/access/local-task-folder-roots'
import { isRecordedLocalRoot } from '../../../workspaces/authorized-roots/registered-worktree-root-match'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'
import { local, pathStore } from './worktree-path-index.test-fixture'
import { loadNoWslMoves } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { getIndexedCatalogWorktreeIds } from './worktree-meta-structure-index'

// Startup loads the move journal and record before any repo removal can run.
let unloadNoWslMoves: () => void
beforeAll(() => {
  unloadNoWslMoves = loadNoWslMoves()
})
afterAll(() => unloadNoWslMoves())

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
      store['runtime'].state.workspaceSession = {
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
