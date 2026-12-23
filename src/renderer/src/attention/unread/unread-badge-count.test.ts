import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import {
  NO_ACTIVITY_STAMPS,
  withWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { dropConfirmedHostRow } from '@/store/slices/worktrees/teardown/host-qualified-worktree-row-removal'
import { mergeFetchedFolderWorkspaceCatalog } from '@/store/folder-workspaces/folder-workspace-catalog'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  countUnreadParentsKeptByChildren,
  countUnreadWorktreesInBucket
} from './unread-badge-count'

it('counts unread copies of one worktree on two hosts as two, as the sidebar shows two rows', () => {
  const id = 'repo-1::/work/feature'
  const count = countUnreadWorktreesInBucket(
    [
      makeWorktree({ id, repoId: 'repo-1', hostId: 'local', isUnread: true }),
      makeWorktree({ id, repoId: 'repo-1', hostId: 'ssh:box', isUnread: true })
    ],
    {
      repoMap: new Map(),
      visibleHostIds: null,
      defaultHostId: 'local',
      hiddenOtherDevicePairings: null
    }
  )
  expect(count.count).toBe(2)
})

it('counts a workspace once when its server is also reached through a relay', () => {
  const id = 'repo-1::/work/feature'
  const relayed = 'runtime:relayed'
  const copyOn = (hostId: ExecutionHostId) =>
    makeWorktree({ id, repoId: 'repo-1', hostId, isUnread: true })
  const count = countUnreadWorktreesInBucket([copyOn(relayed), copyOn('runtime:direct')], {
    repoMap: new Map(),
    visibleHostIds: null,
    defaultHostId: 'local',
    hiddenOtherDevicePairings: null,
    relayedWslCopies: {
      directHostByRelayedHost: new Map([[relayed, 'runtime:direct']]),
      inUseIdentities: new Set()
    }
  })
  expect(count.count).toBe(1)
})

it('counts an unread parent from another device that the sidebar keeps above a child it shows', () => {
  const owned = { runtimeOwnerEnvironmentId: 'env-1' }
  const parent = makeWorktree({
    id: 'repo-1::/work/parent',
    repoId: 'repo-1',
    isUnread: true,
    creatorProvenance: { kind: 'host' },
    ...owned
  })
  const child = makeWorktree({
    id: 'repo-1::/work/child',
    repoId: 'repo-1',
    creatorProvenance: { kind: 'paired-device', deviceId: 'dev-me' },
    ...owned
  })
  const sources = {
    repoMap: new Map(),
    visibleHostIds: null,
    defaultHostId: 'local' as const,
    hiddenOtherDevicePairings: new Map([['env-1', 'dev-me']])
  }
  const bucket = countUnreadWorktreesInBucket([parent, child], sources)
  expect(bucket.count).toBe(0)
  expect(bucket.ownedElsewhere).toEqual([parent])
  const childrenOf = (children: Worktree[]) =>
    new Map([[getWorktreeHostIdentity(parent), children]])
  expect(countUnreadParentsKeptByChildren([parent], childrenOf([child]), sources)).toBe(1)
  expect(countUnreadParentsKeptByChildren([parent], childrenOf([]), sources)).toBe(0)
})

it('counts a kept parent once when its server is also reached through a relay', () => {
  const copyOn = (host: 'relayed' | 'direct', name: string, mine: boolean) =>
    makeWorktree({
      id: `repo-1::/work/${name}`,
      repoId: 'repo-1',
      hostId: `runtime:${host}`,
      runtimeOwnerEnvironmentId: host,
      isUnread: !mine,
      creatorProvenance: mine ? { kind: 'paired-device', deviceId: 'dev-me' } : { kind: 'host' }
    })
  const parents = [copyOn('relayed', 'parent', false), copyOn('direct', 'parent', false)]
  const children = [copyOn('relayed', 'child', true), copyOn('direct', 'child', true)]
  const count = countUnreadParentsKeptByChildren(
    parents,
    new Map(parents.map((parent, index) => [getWorktreeHostIdentity(parent), [children[index]!]])),
    {
      repoMap: new Map(),
      visibleHostIds: null,
      defaultHostId: 'local',
      hiddenOtherDevicePairings: new Map([
        ['relayed', 'dev-me'],
        ['direct', 'dev-me']
      ]),
      relayedWslCopies: {
        directHostByRelayedHost: new Map([['runtime:relayed', 'runtime:direct']]),
        inUseIdentities: new Set()
      }
    }
  )
  expect(count).toBe(1)
})

it('walks a deep hidden lineage chain iteratively without overflowing the call stack', () => {
  const depth = 10_000
  const owned = { runtimeOwnerEnvironmentId: 'env-1' }
  const rows: Worktree[] = []
  for (let index = 0; index < depth; index += 1) {
    rows.push(
      makeWorktree({
        id: `repo-1::/work/node-${index}`,
        repoId: 'repo-1',
        isUnread: index < depth - 1,
        creatorProvenance:
          index === depth - 1 ? { kind: 'paired-device', deviceId: 'dev-me' } : { kind: 'host' },
        ...owned
      })
    )
  }
  const childrenByParent = new Map<string, Worktree[]>()
  for (let index = 0; index < depth - 1; index += 1) {
    childrenByParent.set(getWorktreeHostIdentity(rows[index]!), [rows[index + 1]!])
  }
  const sources = {
    repoMap: new Map(),
    visibleHostIds: null,
    defaultHostId: 'local' as const,
    hiddenOtherDevicePairings: new Map([['env-1', 'dev-me']])
  }
  expect(countUnreadParentsKeptByChildren(rows.slice(0, -1), childrenByParent, sources)).toBe(
    depth - 1
  )
})

it('memoizes stamped rows per (row, stamp) so unaffected rows keep their identity', () => {
  const store = createTestStore()
  const rowA = makeWorktree({ id: 'repo-1::/a', repoId: 'repo-1', lastActivityAt: 1 })
  const rowB = makeWorktree({ id: 'repo-1::/b', repoId: 'repo-1', lastActivityAt: 1 })
  store.setState({ worktreesByRepo: { 'repo-1': [rowA, rowB] } })

  store.getState().bumpWorktreeActivity(rowA.id)
  const first = withWorkspaceActivityStamps([rowA, rowB], {
    worktreeActivityStamps: store.getState().worktreeActivityStamps,
    folderActivityStamps: NO_ACTIVITY_STAMPS
  })

  store.getState().bumpWorktreeActivity(rowB.id)
  const second = withWorkspaceActivityStamps([rowA, rowB], {
    worktreeActivityStamps: store.getState().worktreeActivityStamps,
    folderActivityStamps: NO_ACTIVITY_STAMPS
  })

  expect(second[0]).toBe(first[0])
  expect(second[1]).not.toBe(first[1])
  expect(second[1]!.lastActivityAt).toBeGreaterThan(rowB.lastActivityAt)
})

it('reports only dropped folders from mergeFetchedFolderWorkspaceCatalog', () => {
  const folder = (id: string, name: string): FolderWorkspace => ({
    id,
    projectGroupId: 'group-1',
    name,
    folderPath: `/folders/${id}`,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  })
  const kept = folder('f1', 'One')
  const dropped = folder('f2', 'Two')

  const renamed = mergeFetchedFolderWorkspaceCatalog(
    { hostId: 'local', folderWorkspaces: [folder('f1', 'Renamed'), dropped] },
    [kept, dropped],
    []
  )
  expect(renamed.removedFolderWorkspaces).toEqual([])

  const afterDrop = mergeFetchedFolderWorkspaceCatalog(
    { hostId: 'local', folderWorkspaces: [kept] },
    [kept, dropped],
    []
  )
  expect(afterDrop.removedFolderWorkspaces).toEqual([dropped])
})

it('retires only the removed copy stamp on a same-id host-twin delete', () => {
  const store = createTestStore()
  const id = 'repo-1::/work/twin'
  const localCopy = makeWorktree({ id, repoId: 'repo-1', hostId: 'local', lastActivityAt: 1 })
  const remoteCopy = makeWorktree({ id, repoId: 'repo-1', hostId: 'ssh:box', lastActivityAt: 1 })
  store.setState({ worktreesByRepo: { 'repo-1': [localCopy, remoteCopy] } })
  store.getState().bumpWorktreeActivity(id)

  const localKey = composeWorktreeHostIdentity('local', id)
  const remoteKey = composeWorktreeHostIdentity('ssh:box', id)
  expect(store.getState().worktreeActivityStamps.table.byKey.has(localKey)).toBe(true)
  expect(store.getState().worktreeActivityStamps.table.byKey.has(remoteKey)).toBe(true)

  dropConfirmedHostRow(store.setState, id, 'local', 'ssh:box')
  expect(store.getState().worktreeActivityStamps.table.byKey.has(localKey)).toBe(false)
  expect(store.getState().worktreeActivityStamps.table.byKey.has(remoteKey)).toBe(true)
})
