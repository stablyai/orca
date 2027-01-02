import { expect, it } from 'vitest'
import type { HostRepoCatalogSnapshot } from '#shared/execution-host/host-repo-catalog-snapshot'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { MobileProjectSectionCatalog } from '#shared/sidebar-list/catalog/mobile-project-sections-contract'
import { withSavedServerProjects } from '../runtime/sidebar-inputs/catalog/sidebar-project-catalog'
import {
  listHostRepoCatalogSeeds,
  listHostRepoCatalogSnapshots,
  recordHostRepoCatalogAnswer,
  type HostRepoCatalogSnapshotStore
} from './host-repo-catalog-snapshot-recorder'

it('keeps a paired server’s last project list for the next offline start', () => {
  const saved: Record<string, HostRepoCatalogSnapshot> = {}
  const store: HostRepoCatalogSnapshotStore = {
    // Round-trip through JSON to match disk persistence across a desktop restart.
    getHostRepoCatalogSnapshots: () => JSON.parse(JSON.stringify(saved)),
    setHostRepoCatalogSnapshot: (environmentId, snapshot) => {
      if (snapshot) {
        saved[environmentId] = JSON.parse(JSON.stringify(snapshot))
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
    // Round-trip through JSON to match disk persistence across a desktop restart.
    getHostRepoCatalogSnapshots: () => JSON.parse(JSON.stringify(saved)),
    setHostRepoCatalogSnapshot: (environmentId, snapshot) => {
      if (snapshot) {
        saved[environmentId] = JSON.parse(JSON.stringify(snapshot))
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

it('does not surface unopened repos or unreferenced groups from pre-upgrade snapshots lacking hiddenAt', async () => {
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
  const executionHostId = toRuntimeExecutionHostId('env-legacy')
  // Pre-upgrade snapshot written before hiddenAt was preserved: hidden-repo lacks hiddenAt.
  const saved: Record<string, HostRepoCatalogSnapshot> = {
    'env-legacy': {
      repos: [
        {
          id: 'open-repo',
          path: '/srv/open',
          displayName: 'open',
          badgeColor: '#fff',
          addedAt: 1,
          projectGroupId: 'child-group',
          projectGroupOrder: 0
        },
        {
          id: 'hidden-repo',
          path: '/srv/hidden',
          displayName: 'hidden',
          badgeColor: '#fff',
          addedAt: 2,
          projectGroupId: 'hidden-group',
          projectGroupOrder: 0
        }
      ],
      projectGroups: [
        group('root-group', 'Root'),
        group('child-group', 'Child', 'root-group'),
        group('hidden-group', 'Hidden Group')
      ]
    }
  }
  const store: HostRepoCatalogSnapshotStore = {
    // Round-trip through JSON to match disk persistence across a desktop restart.
    getHostRepoCatalogSnapshots: () => JSON.parse(JSON.stringify(saved)),
    setHostRepoCatalogSnapshot: (environmentId, snapshot) => {
      if (snapshot) {
        saved[environmentId] = JSON.parse(JSON.stringify(snapshot))
      }
    }
  }
  const heldCatalog: MobileProjectSectionCatalog = {
    repos: [
      {
        id: 'open-repo',
        path: '/srv/open',
        displayName: 'open',
        badgeColor: '#fff',
        executionHostId,
        projectGroupId: 'child-group'
      }
    ],
    projects: [],
    setups: [],
    projectOrderBy: 'manual',
    projectGroups: []
  }

  // Pre-upgrade snapshot: unopened repos and unreferenced groups stay out, while held repos still get their ancestor groups.
  const preUpgrade = await withSavedServerProjects(
    heldCatalog,
    { parts: { hostRepoCatalogSnapshots: store } },
    async () => ['env-legacy']
  )
  expect(preUpgrade.repos.map((r) => r.id)).toEqual(['open-repo'])
  expect(preUpgrade.projectGroups?.map((g) => g.id)).toEqual(['root-group', 'child-group'])

  // A projectGroup.list before a fresh repo.list must not mark the old repo list as hiddenAt-aware.
  recordHostRepoCatalogAnswer(store, { id: 'env-legacy' }, 'projectGroup.list', {
    id: '1',
    ok: true,
    result: { groups: saved['env-legacy'].projectGroups },
    _meta: { runtimeId: 'runtime-1' }
  })
  const afterGroupsOnly = await withSavedServerProjects(
    heldCatalog,
    { parts: { hostRepoCatalogSnapshots: store } },
    async () => ['env-legacy']
  )
  expect(afterGroupsOnly.repos.map((r) => r.id)).toEqual(['open-repo'])
  expect(afterGroupsOnly.projectGroups?.map((g) => g.id)).toEqual(['root-group', 'child-group'])

  // Once a fresh repo.list is recorded, hiddenAt is preserved and offline supplementation includes full repos & groups.
  recordHostRepoCatalogAnswer(store, { id: 'env-legacy' }, 'repo.list', {
    id: '2',
    ok: true,
    result: {
      repos: [
        {
          id: 'open-repo',
          path: '/srv/open',
          displayName: 'open',
          badgeColor: '#fff',
          addedAt: 1,
          projectGroupId: 'child-group',
          projectGroupOrder: 0
        },
        {
          id: 'empty-visible-repo',
          path: '/srv/visible',
          displayName: 'visible',
          badgeColor: '#fff',
          addedAt: 2,
          projectGroupId: 'root-group',
          projectGroupOrder: 1
        },
        {
          id: 'hidden-repo',
          path: '/srv/hidden',
          displayName: 'hidden',
          badgeColor: '#fff',
          addedAt: 3,
          projectGroupId: 'hidden-group',
          projectGroupOrder: 0,
          hiddenAt: 1700000000000
        }
      ]
    },
    _meta: { runtimeId: 'runtime-1' }
  })
  const postUpgrade = await withSavedServerProjects(
    heldCatalog,
    { parts: { hostRepoCatalogSnapshots: store } },
    async () => ['env-legacy']
  )
  expect(postUpgrade.repos.map(({ id, hiddenAt }) => ({ id, hiddenAt }))).toEqual([
    { id: 'open-repo', hiddenAt: undefined },
    { id: 'empty-visible-repo', hiddenAt: undefined },
    { id: 'hidden-repo', hiddenAt: 1700000000000 }
  ])
  expect(postUpgrade.projectGroups?.map((g) => g.id)).toEqual([
    'root-group',
    'child-group',
    'hidden-group'
  ])

  // Online servers do not get supplemented from disk.
  const whileOnline = await withSavedServerProjects(
    heldCatalog,
    { parts: { hostRepoCatalogSnapshots: store } },
    async () => []
  )
  expect(whileOnline).toBe(heldCatalog)
})
