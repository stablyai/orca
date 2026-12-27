import { expect, it } from 'vitest'
import type { HostRepoCatalogSnapshot } from '../../shared/execution-host/host-repo-catalog-snapshot'
import {
  listHostRepoCatalogSeeds,
  listHostRepoCatalogSnapshots,
  recordHostRepoCatalogAnswer,
  type HostRepoCatalogSnapshotStore
} from './host-repo-catalog-snapshot-recorder'

it('keeps a paired server’s last project list for the next offline start', () => {
  const saved: Record<string, HostRepoCatalogSnapshot> = {}
  const store: HostRepoCatalogSnapshotStore = {
    getHostRepoCatalogSnapshots: () => saved,
    setHostRepoCatalogSnapshot: (environmentId, snapshot) => {
      if (snapshot) {
        saved[environmentId] = snapshot
      }
    }
  }
  const paired = { id: 'env-1' }
  const answer = (method: string, result: unknown) =>
    recordHostRepoCatalogAnswer(store, paired, method, {
      id: '1',
      ok: true,
      result,
      _meta: { runtimeId: 'runtime-1' }
    })
  const repo = (id: string, projectGroupId?: string, projectGroupOrder?: number) => ({
    id,
    path: `/srv/${id}`,
    displayName: id,
    ...(projectGroupId ? { projectGroupId } : {}),
    ...(projectGroupOrder !== undefined ? { projectGroupOrder } : {})
  })
  const group = (id: string, name: string, parentGroupId: string | null = null) => ({
    id,
    name,
    parentPath: `/srv/${name}`,
    parentGroupId,
    createdFrom: 'folder-scan' as const,
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  })

  answer('repo.list', { repos: [repo('kept', 'child-group', 2), repo('removed')] })
  answer('repo.list', { repos: [repo('kept', 'child-group', 2)] })
  answer('projectGroup.list', {
    groups: [group('root-group', 'remote-mac'), group('child-group', 'subgroup-a', 'root-group')]
  })
  answer('folderWorkspace.list', { folderWorkspaces: [] })

  const seed = listHostRepoCatalogSeeds(store, [paired])['env-1']
  expect(
    seed?.repos.map(({ id, projectGroupId, projectGroupOrder }) => ({
      id,
      projectGroupId,
      projectGroupOrder
    }))
  ).toEqual([{ id: 'kept', projectGroupId: 'child-group', projectGroupOrder: 2 }])
  expect(seed?.projectGroups?.map(({ id, parentGroupId }) => ({ id, parentGroupId }))).toEqual([
    { id: 'root-group', parentGroupId: null },
    { id: 'child-group', parentGroupId: 'root-group' }
  ])
  expect(seed?.openWorkspacesOnly).toBe(true)
  // The WSL move cleanup must not read a paired server as a WSL host.
  expect(listHostRepoCatalogSnapshots(store, [paired])).toEqual({})
})

it('retains a projectGroup.list answer received before the first repo.list without seeding early', () => {
  const saved: Record<string, HostRepoCatalogSnapshot> = {}
  const store: HostRepoCatalogSnapshotStore = {
    getHostRepoCatalogSnapshots: () => saved,
    setHostRepoCatalogSnapshot: (environmentId, snapshot) => {
      if (snapshot) {
        saved[environmentId] = snapshot
      }
    }
  }
  const paired = { id: 'env-early-group' }
  const answer = (method: string, result: unknown) =>
    recordHostRepoCatalogAnswer(store, paired, method, {
      id: '1',
      ok: true,
      result,
      _meta: { runtimeId: 'runtime-1' }
    })

  answer('projectGroup.list', {
    groups: [
      {
        id: 'root-group',
        name: 'remote-mac',
        parentPath: '/srv/remote-mac',
        parentGroupId: null,
        createdFrom: 'folder-scan',
        tabOrder: 0,
        isCollapsed: true,
        color: null,
        createdAt: 1,
        updatedAt: 1
      }
    ]
  })

  // Before the first repo.list arrives, nothing is persisted or seeded (so open projects are never marked removed).
  expect(saved).toEqual({})
  expect(listHostRepoCatalogSeeds(store, [paired])).toEqual({})

  answer('repo.list', {
    repos: [
      {
        id: 'kept',
        path: '/srv/kept',
        displayName: 'kept',
        projectGroupId: 'root-group',
        projectGroupOrder: 1
      }
    ]
  })

  const seed = listHostRepoCatalogSeeds(store, [paired])['env-early-group']
  expect(seed?.repos.map(({ id, projectGroupId }) => ({ id, projectGroupId }))).toEqual([
    { id: 'kept', projectGroupId: 'root-group' }
  ])
  expect(seed?.projectGroups?.map(({ id, isCollapsed }) => ({ id, isCollapsed }))).toEqual([
    { id: 'root-group', isCollapsed: true }
  ])
  expect(seed?.openWorkspacesOnly).toBe(true)
})
