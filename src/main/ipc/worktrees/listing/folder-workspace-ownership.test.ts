import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { snapshotFolderConnections } from '#shared/folder-workspaces/folder-workspace-host-id'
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

it('preserves local and SSH twins across restart and refuses an unqualified status change', async () => {
  const store = createStore()
  const group = store.createProjectGroup({ name: 'Notes', createdFrom: 'manual' })
  const input = { workspaceId: 'same', projectGroupId: group.id, folderPath: testState.dir }
  const local = store.createFolderWorkspace(input)
  const statusOwner = { hostId: 'local' as const, createdAt: local.createdAt }
  expect(
    store.updateFolderWorkspace(
      'same',
      { workspaceStatus: 'completed' },
      {
        statusOwner: { ...statusOwner, hostId: 'ssh:box' }
      }
    )
  ).toBeNull()
  expect(
    store.updateFolderWorkspace(
      'same',
      { workspaceStatus: 'todo' },
      { statusOwner, requireUniqueId: true }
    )?.workspaceStatus
  ).toBe('todo')
  const ssh = store.createFolderWorkspace({ ...input, connectionId: 'box' })
  ssh.workspaceStatus = 'qa'
  expect(
    store.updateFolderWorkspace(
      'same',
      { workspaceStatus: 'completed' },
      { statusOwner, requireUniqueId: true }
    )
  ).toBeNull()
  expect(local.workspaceStatus).toBe('todo')
  expect(store.updateFolderWorkspace('same', { workspaceStatus: 'completed' })).toBeNull()
  expect(
    store.updateFolderWorkspace(
      'same',
      { workspaceStatus: 'completed' },
      {
        statusOwner: { ...statusOwner, createdAt: local.createdAt - 1 }
      }
    )
  ).toBeNull()
  expect(
    store.updateFolderWorkspace(
      'same',
      { workspaceStatus: 'completed', name: 'wrong' },
      { statusOwner }
    )
  ).toBeNull()
  expect(
    store.updateFolderWorkspace('same', { workspaceStatus: 'completed' }, { statusOwner })
  ).toBe(local)
  expect(ssh.workspaceStatus).toBe('qa')
  expect(
    store.updateFolderWorkspace(
      'same',
      { workspaceStatus: 'in-review' },
      {
        statusOwner: { hostId: 'ssh:box', createdAt: ssh.createdAt }
      }
    )
  ).toBe(ssh)
  expect(store.removeFolderWorkspace('same')).toBe(false)
  await store.flushPendingOrThrowAsync()
  await closeTestStores()

  const reopened = createStore()
  expect(reopened.updateFolderWorkspace('same', { workspaceStatus: 'completed' })).toBeNull()
  expect(reopened.getFolderWorkspaces()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        connectionId: null,
        workspaceStatus: 'completed',
        workspaceStatusRevision: 2
      }),
      expect.objectContaining({
        connectionId: 'box',
        workspaceStatus: 'in-review',
        workspaceStatusRevision: 1
      })
    ])
  )
  reopened.createFolderWorkspace(input)
  expect(
    reopened.updateFolderWorkspace('same', { workspaceStatus: 'todo' }, { statusOwner })
  ).toBeNull()
})

it('keeps twins whose SSH ownership is inherited from the group across restart', async () => {
  const store = createStore()
  for (const connectionId of [null, 'box']) {
    const group = store.createProjectGroup({ name: 'Notes', createdFrom: 'manual', connectionId })
    const row = store.createFolderWorkspace({
      workspaceId: 'same',
      projectGroupId: group.id,
      folderPath: testState.dir
    })
    row.connectionId = null
    row.workspaceStatus = connectionId ? 'qa' : 'todo'
  }
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  const reopened = createStore()
  expect(
    reopened
      .getFolderWorkspaces()
      .map((row) => row.workspaceStatus)
      .sort()
  ).toEqual(['qa', 'todo'])
  const rows = reopened.getFolderWorkspaces().map((row) => ({ ...row, connectionId: null }))
  const before = structuredClone(rows)
  const catalog = snapshotFolderConnections(rows, reopened.getProjectGroups())
  expect(catalog).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ workspaceStatus: 'qa', connectionId: 'box' }),
      expect.objectContaining({
        workspaceStatus: 'todo',
        connectionId: null,
        connectionResolved: true
      })
    ])
  )
  expect(rows).toEqual(before)
  expect(reopened.updateFolderWorkspace('same', { workspaceStatus: 'completed' })).toBeNull()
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
