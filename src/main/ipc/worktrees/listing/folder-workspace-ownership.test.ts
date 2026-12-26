import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { listFolderRepoWorktrees } from './folder-workspace-catalog'
import { hasConflictingStoredWorktreeOwner } from '../../../workspaces/catalog/worktree-host-ownership'

const repo = makeRepo({ id: 'p', path: '/work/a::workspace:b', kind: 'folder' })
const rootId = 'p::/work/a::workspace:b'
const instanceId = `${rootId}::workspace:one`

beforeEach(async () => {
  testState.dir = await mkdtemp(join(tmpdir(), 'orca-folder-ownership-'))
})

afterEach(async () => {
  await closeTestStores()
  await removeTree(testState.dir)
})

it('refuses a folder listing exactly while another host claims one of its rows', () => {
  const store = createStore()
  store.addRepo(repo)
  const save = (id: string, hostId: 'local' | 'ssh:box') =>
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId }), { displayName: id })
  const listed = () => listFolderRepoWorktrees(store, repo, false)?.map((row) => row.id)
  save(rootId, 'local')
  save('p::/work/a::workspace:elsewhere', 'ssh:box')
  expect(listed()).toEqual([rootId])

  save(instanceId, 'ssh:box')
  expect(listed()).toBeUndefined()

  store.removeWorktreeMeta(hostWorktreeTarget({ id: instanceId, hostId: 'ssh:box' }))
  expect(listed()).toEqual([rootId])

  save(instanceId, 'local')
  expect(listed()).toEqual([rootId, instanceId])
})

it('treats a row saved without a host as a conflict once two hosts register the project', () => {
  const store = createStore()
  store.addRepo(repo)
  store.setWorktreeMeta(hostWorktreeTarget({ id: rootId, hostId: 'local' }), {})
  delete store.getAllWorktreeMeta()[rootId].hostId
  expect(hasConflictingStoredWorktreeOwner(store, repo, [rootId])).toBe(false)
  expect(listFolderRepoWorktrees(store, repo, false)).toHaveLength(1)

  store.addRepo({ ...repo, connectionId: 'box' })
  expect(hasConflictingStoredWorktreeOwner(store, repo, [rootId])).toBe(true)
  expect(listFolderRepoWorktrees(store, repo, false)).toBeNull()
})
