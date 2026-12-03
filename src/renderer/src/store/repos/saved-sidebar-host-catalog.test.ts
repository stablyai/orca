import { withHostCatalogSnapshotRepos } from './host-repo-catalog-seed'
import { getProjectSectionCatalogFromState } from '../../runtime/sync-runtime-graph/project-section-catalog'
import { ProjectSectionCatalogSchema } from '../../../../shared/sidebar-list/catalog/project-section-catalog-schema'
import { buildSidebarFeedCatalog } from '../../../../shared/sidebar-list/catalog/sidebar-feed-catalog'
import type { ManualRepoOrderEntry } from '../../../../shared/ui-chrome/ui-chrome-types'
import { expect, it } from 'vitest'
import {
  createHostCatalogRecorder,
  listHostRepoCatalogSnapshots
} from '../../../../main/host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import type { HostRepoCatalogSnapshot } from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { EMPTY_SIDEBAR_FEED_DOMAINS } from '../../../../shared/sidebar-feed-client/sidebar-feed-snapshot'
import {
  buildSidebarFeedRows,
  type SidebarFeedView
} from '../../../../shared/sidebar-list/feed/sidebar-feed-rows'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../shared/workspace-view/workspace-row-filters'
import {
  isSavedSidebarRow,
  retireSavedSidebarHostCatalog,
  seedSidebarHostCatalogs,
  selectSidebarHostCatalog
} from './saved-sidebar-host-catalog'

function catalogStore() {
  const snapshots: Record<string, HostRepoCatalogSnapshot> = {}
  return {
    getHostRepoCatalogSnapshots: () => snapshots,
    setHostRepoCatalogSnapshot(id: string, value: HostRepoCatalogSnapshot | null) {
      if (value) {
        snapshots[id] = value
      } else {
        delete snapshots[id]
      }
    }
  }
}

const server = { id: 'linux' }
const answer = (result: unknown) => ({
  id: 'catalog',
  ok: true as const,
  result,
  _meta: { runtimeId: 'remote' }
})
const group: ProjectGroup = {
  id: 'group',
  name: 'Remote projects',
  parentPath: '/private',
  createdFrom: 'folder-scan',
  createdAt: 1,
  updatedAt: 1,
  tabOrder: 1,
  parentGroupId: null,
  isCollapsed: false,
  color: null
}
function repo(id: string, projectGroupOrder?: number): Repo {
  return {
    id,
    path: `/work/${id}`,
    displayName: id,
    addedAt: 1,
    badgeColor: '#abcdef',
    projectGroupId: 'group',
    projectGroupOrder
  }
}
const cold = {
  repos: [],
  manualRepoOrder: [],
  projectGroups: [],
  removedRuntimeEnvironmentIds: new Set<string>(),
  savedSidebarHostCatalogs: {}
}
const view: SidebarFeedView = {
  groupBy: 'repo',
  sortBy: 'manual',
  projectOrderBy: 'manual',
  collapsedGroups: new Set(),
  filters: NO_WORKSPACE_ROW_FILTERS,
  workspaceHostScope: 'all',
  visibleWorkspaceHostIds: null,
  workspaceStatuses: [],
  pinnedDisplayPolicy: 'single-location',
  defaultHostId: 'local',
  hostLabelOverrides: new Map(),
  localHostLabel: 'Desktop'
}

function headers(
  catalog: ReturnType<typeof selectSidebarHostCatalog>,
  host?: 'local' | `runtime:${string}`
) {
  return buildSidebarFeedRows(
    EMPTY_SIDEBAR_FEED_DOMAINS,
    { ...catalog, projectGrouping: { projects: [], projectHostSetups: [] } },
    host ? { ...view, workspaceHostScope: host, visibleWorkspaceHostIds: [host] } : view
  ).rows.flatMap((row) => (row.type === 'header' ? [[row.label, row.projectGroupDepth]] : []))
}

it.each(['older first', 'newer first'] as const)(
  'keeps the older successful catalog when the newer call fails (%s)',
  (completionOrder) => {
    const disk = catalogStore()
    const begin = createHostCatalogRecorder(disk)
    const older = begin(server, 'repo.list')
    const newer = begin(server, 'repo.list')
    const success = answer({ repos: [repo('A')] })
    if (completionOrder === 'older first') {
      older?.(success)
      newer?.({ id: 'catalog', ok: false, error: { code: 'offline', message: 'Host offline' } })
    } else {
      newer?.()
      older?.(success)
    }
    expect(listHostRepoCatalogSnapshots(disk, [server]).linux?.repos.map((row) => row.id)).toEqual([
      'A'
    ])
  }
)

it('keeps the newest valid group list when a later answer is malformed', () => {
  const disk = catalogStore()
  const begin = createHostCatalogRecorder(disk)
  const older = begin(server, 'projectGroup.list')
  const newer = begin(server, 'projectGroup.list')
  begin(server, 'projectGroup.list')?.(answer({ groups: [{}] }))
  newer?.(answer({ groups: [] }))
  older?.(answer({ groups: [group] }))
  expect(listHostRepoCatalogSnapshots(disk, [server]).linux?.groups).toEqual([])
})

it('restores the manual order of group members without a project group order', () => {
  const snapshots = {
    linux: { repos: [repo('A'), repo('B')], groups: [group], sidebarOnly: true as const }
  }
  const state = {
    ...cold,
    manualRepoOrder: [{ hostId: 'runtime:linux' as const, repoId: 'B' }],
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots)
  }
  expect(headers(selectSidebarHostCatalog(state))).toEqual([
    ['Remote projects', 0],
    ['B', 1],
    ['A', 1]
  ])
})

it('orders saved-only and live projects together and anchors a saved twin to its live row', () => {
  const snapshots = {
    linux: {
      repos: [repo('C'), { ...repo('Twin'), displayName: 'Saved twin' }, repo('A')],
      sidebarOnly: true as const
    }
  }
  const state = {
    ...cold,
    repos: [repo('B'), { ...repo('Twin'), displayName: 'Live twin' }],
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots)
  }
  const manualRepoOrder: ManualRepoOrderEntry[] = [
    { hostId: 'runtime:linux', repoId: 'Twin' },
    { hostId: 'runtime:linux', repoId: 'A' },
    { hostId: 'local', repoId: 'B' }
  ]
  const catalog = selectSidebarHostCatalog({ ...state, manualRepoOrder })
  expect(headers(catalog)).toEqual([
    ['A', 0],
    ['B', 0],
    ['Live twin', 0],
    ['C', 0]
  ])
  const served = ProjectSectionCatalogSchema.parse(
    getProjectSectionCatalogFromState({
      ...state,
      manualRepoOrder,
      projects: [],
      projectHostSetups: [],
      projectOrderBy: 'manual'
    })
  )
  const scoped = buildSidebarFeedRows(
    EMPTY_SIDEBAR_FEED_DOMAINS,
    buildSidebarFeedCatalog(served, [], []),
    {
      ...view,
      visibleWorkspaceHostIds: ['runtime:linux']
    }
  )
  expect(
    scoped.rows.flatMap((row) =>
      row.type === 'header' ? [[row.label, row.repo?.displayName]] : []
    )
  ).toEqual([
    ['Live twin', 'Saved twin'],
    ['A', 'A'],
    ['C', 'C']
  ])
  expect(headers(catalog, 'local')).toEqual([
    ['B', 0],
    ['Live twin', 0]
  ])
  const partial = selectSidebarHostCatalog({
    ...state,
    manualRepoOrder: [
      { hostId: 'runtime:linux', repoId: 'missing' },
      { hostId: 'local', repoId: 'A' },
      { hostId: 'runtime:linux', repoId: 'Twin' }
    ]
  })
  expect(headers(partial, 'runtime:linux')).toEqual([
    ['Saved twin', 0],
    ['C', 0],
    ['A', 0]
  ])
  expect(
    headers(
      selectSidebarHostCatalog({
        ...state,
        manualRepoOrder: [{ hostId: 'local', repoId: 'A' }]
      })
    )
  ).toEqual([
    ['B', 0],
    ['Live twin', 0],
    ['C', 0],
    ['A', 0]
  ])
})

it('ranks live projects first and keeps a saved twin from replacing the live row', () => {
  const snapshots = {
    linux: {
      repos: [{ ...repo('A'), displayName: 'Saved A' }, repo('C')],
      sidebarOnly: true as const
    }
  }
  const state = {
    ...cold,
    repos: [repo('B'), { ...repo('A'), displayName: 'Live A' }],
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots)
  }
  const catalog = selectSidebarHostCatalog(state)
  expect(headers(catalog)).toEqual([
    ['B', 0],
    ['Live A', 0],
    ['C', 0]
  ])
  expect(headers(catalog, 'runtime:linux')).toEqual([
    ['Saved A', 0],
    ['C', 0]
  ])
})

it('recovers the grouped sidebar on a cold offline start and retires each catalog only on a live answer', () => {
  const disk = catalogStore()
  const begin = createHostCatalogRecorder(disk)
  const outdated = begin(server, 'repo.list')
  begin(server, 'projectGroup.list')?.(answer({ groups: [group] }))
  begin(
    server,
    'repo.list'
  )?.(answer({ repos: [repo('B', 2), repo('A', 1), { ...repo('hidden', 0), hiddenAt: 1 }] }))
  outdated?.(answer({ repos: [] }))
  begin(server, 'repo.list')?.()
  begin(server, 'repo.list')?.(answer({ repos: [{}] }))
  begin(
    { id: 'recipe', source: 'ephemeral-vm' },
    'repo.list'
  )?.(answer({ repos: [repo('ghost', 1)] }))
  const snapshots = listHostRepoCatalogSnapshots(disk, [
    server,
    { id: 'recipe', source: 'ephemeral-vm' }
  ])
  const state = { ...cold, savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots) }
  expect(headers(selectSidebarHostCatalog(state))).toEqual([
    ['Remote projects', 0],
    ['A', 1],
    ['B', 1]
  ])
  expect(selectSidebarHostCatalog(state).projectGroups[0]).toMatchObject({
    parentPath: null,
    executionHostId: 'runtime:linux'
  })
  expect(isSavedSidebarRow(selectSidebarHostCatalog(state).repos[0])).toBe(true)
  expect(isSavedSidebarRow(selectSidebarHostCatalog(state).projectGroups[0])).toBe(true)
  expect(state.repos).toEqual([])
  expect(state.projectGroups).toEqual([])
  const refreshed = {
    ...state,
    ...retireSavedSidebarHostCatalog(state, 'runtime:linux', 'repos'),
    repos: [{ ...repo('B', 0), executionHostId: 'runtime:linux' as const }]
  }
  expect(isSavedSidebarRow(selectSidebarHostCatalog(refreshed).repos[0])).toBe(false)
  expect(headers(selectSidebarHostCatalog(refreshed))).toEqual([
    ['Remote projects', 0],
    ['B', 1]
  ])
  const empty = {
    ...refreshed,
    ...retireSavedSidebarHostCatalog(refreshed, 'runtime:linux', 'groups'),
    projectGroups: []
  }
  expect(
    headers(
      selectSidebarHostCatalog({
        ...empty,
        savedSidebarHostCatalogs: seedSidebarHostCatalogs(empty, snapshots)
      })
    )
  ).toEqual([['B', 0]])
  expect(
    selectSidebarHostCatalog({ ...state, removedRuntimeEnvironmentIds: new Set(['linux']) }).repos
  ).toEqual([])
  expect(listHostRepoCatalogSnapshots(disk, [])).toEqual({})
})

it('keeps matching ids on separate hosts and prefers current local sidebar metadata', () => {
  const disk = catalogStore()
  const begin = createHostCatalogRecorder(disk)
  const sibling = { id: 'sibling' }
  for (const host of [server, sibling]) {
    begin(host, 'repo.list')?.(answer({ repos: [repo('shared', 1)] }))
    begin(host, 'projectGroup.list')?.(answer({ groups: [{ ...group, name: host.id }] }))
  }
  begin(server, 'repo.list')?.(answer({ repos: [] }))
  const snapshots = listHostRepoCatalogSnapshots(disk, [server, sibling])
  const state = {
    ...cold,
    repos: [
      { ...repo('shared', 4), displayName: 'Current', executionHostId: 'runtime:sibling' as const }
    ],
    projectGroups: [{ ...group, name: 'Current group', executionHostId: 'runtime:sibling' }],
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots)
  }
  const visible = selectSidebarHostCatalog(state)
  expect(visible.repos.map((row) => [row.executionHostId, row.displayName])).toEqual([
    ['runtime:sibling', 'Current']
  ])
  expect(visible.projectGroups.map((row) => [row.executionHostId, row.name])).toEqual([
    ['runtime:linux', 'linux'],
    ['runtime:sibling', 'Current group']
  ])
  expect(
    selectSidebarHostCatalog({ ...state, removedRuntimeEnvironmentIds: new Set(['linux']) })
      .projectGroups
  ).toEqual(state.projectGroups)
})

it('keeps a pre-upgrade WSL repo-only snapshot without inventing a paired-server catalog', () => {
  const disk = catalogStore()
  const wsl = {
    id: 'wsl',
    orcadDeployment: { kind: 'wsl' as const, distro: 'Ubuntu', localPort: 8123, remotePort: 8123 }
  }
  const oldRepo = {
    id: 'old',
    displayName: 'Old',
    path: '/work/old',
    badgeColor: '#abcdef',
    addedAt: 1
  }
  disk.setHostRepoCatalogSnapshot('wsl', { repos: [oldRepo] })
  const snapshots = listHostRepoCatalogSnapshots(disk, [wsl, server])
  expect(snapshots).toEqual({ wsl: { repos: [oldRepo] } })
  const repos = withHostCatalogSnapshotRepos([], snapshots, new Set())
  expect(repos).toEqual([{ ...oldRepo, executionHostId: 'runtime:wsl' }])
  const state = {
    ...cold,
    repos,
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots)
  }
  expect(headers(selectSidebarHostCatalog(state))).toEqual([['Old', 0]])
})

it('renders scoped copies of a group without borrowing the other server’s label or repo', () => {
  const disk = catalogStore(),
    begin = createHostCatalogRecorder(disk)
  for (const id of ['linux', 'sibling']) {
    begin(
      { id },
      'repo.list'
    )?.(answer({ repos: [{ ...repo('twin', 1), displayName: `${id} repo` }] }))
    begin({ id }, 'projectGroup.list')?.(answer({ groups: [{ ...group, name: `${id} group` }] }))
  }
  const snapshots = listHostRepoCatalogSnapshots(disk, [server, { id: 'sibling' }])
  const catalog = selectSidebarHostCatalog({
    ...cold,
    savedSidebarHostCatalogs: seedSidebarHostCatalogs(cold, snapshots)
  })
  expect(headers(catalog, 'runtime:linux')).toEqual([
    ['linux group', 0],
    ['linux repo', 1]
  ])
  expect(headers(catalog, 'runtime:sibling')).toEqual([
    ['sibling group', 0],
    ['sibling repo', 1]
  ])
})
