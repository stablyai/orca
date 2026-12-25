import { describe, expect, it } from 'vitest'
import { NO_HIDDEN_PROJECTS } from '../../../../src/shared/project/catalog/hidden-projects'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import type { Repo } from '../../../../src/shared/repository/repo-types'
import { buildMobileProjectSectionCatalog } from '../../../../src/shared/sidebar-list/catalog/mobile-project-sections-contract'
import { ProjectSectionCatalogSchema } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  buildProjectSectionCatalog,
  hasReadableProjectGroupMembership
} from '../project-sections/project-section-catalog'
import { buildPreFeedSections } from '../../host-screen/sidebar-feed/host-sidebar-feed-sections'
import { INITIAL_MOBILE_VIEW } from './workspace-view-settings'
import { buildSections } from './workspace-list-sections'
import type { Worktree } from './workspace-list-types'

const row = (worktreeId: string, extra: Partial<Worktree> = {}): Worktree => ({
  worktreeId,
  repoId: worktreeId,
  repo: worktreeId,
  branch: worktreeId,
  displayName: worktreeId,
  path: `/wt/${worktreeId}`,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null,
  ...extra
})

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  displayName: id,
  path: `/src/${id}`,
  badgeColor: '#000000',
  addedAt: 0,
  ...extra
})

describe('mobile folder workspace project filtering', () => {
  it('hides unrelated folder workspaces under a mobile project filter and restores them when cleared', () => {
    const groupA: ProjectGroup = {
      id: 'pg-a',
      name: 'Group A',
      parentPath: '/groups/a',
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
    const groupB: ProjectGroup = { ...groupA, id: 'pg-b', name: 'Group B', parentPath: '/groups/b' }
    const catalog = buildProjectSectionCatalog(
      ProjectSectionCatalogSchema.parse(
        buildMobileProjectSectionCatalog(
          [repo('repo-a', { projectGroupId: 'pg-a' }), repo('repo-b', { projectGroupId: 'pg-b' })],
          { projects: [], setups: [] },
          'manual'
        )
      ),
      [],
      [groupA, groupB],
      null,
      null
    )
    const rows = [
      row('wt-a', { repoId: 'repo-a' }),
      row('folder:fw-a', {
        repoId: 'folder-workspace:pg-a',
        workspaceKind: 'folder-workspace'
      }),
      row('folder:fw-b', {
        repoId: 'folder-workspace:pg-b',
        workspaceKind: 'folder-workspace'
      })
    ]
    const listIds = (filterRepoIds: string[]) =>
      buildSections({
        t: (_key, fallback) => fallback,
        worktrees: rows,
        sortMode: 'manual',
        filters: { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds },
        search: '',
        groupMode: 'repo',
        pinnedIds: new Set(),
        projectCatalog: catalog
      }).flatMap((section) => section.data.map((item) => item.row.worktreeId))

    expect(listIds(['repo-a'])).toEqual(['folder:fw-a', 'wt-a'])
    expect(listIds([])).toEqual(['folder:fw-a', 'wt-a', 'folder:fw-b'])
  })

  it('preserves Home-style folder workspaces and hidden-only SSH selections in mobile lists', () => {
    const homeRepoA = JSON.stringify(['host-1', 'repo-a'])
    const homeFolderRepo = JSON.stringify(['host-1', 'folder-workspace:pg-a'])
    const homeCatalog = buildProjectSectionCatalog(
      null,
      [{ id: homeRepoA, displayName: 'Repo A', path: '/repos/a' }],
      [],
      null,
      'manual'
    )
    const homeIds = buildSections({
      t: (_key, fallback) => fallback,
      worktrees: [
        row('wt-a', { repoId: homeRepoA }),
        row('folder:fw-home', { repoId: homeFolderRepo, workspaceKind: 'folder-workspace' })
      ],
      sortMode: 'manual',
      filters: { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: [homeRepoA] },
      search: '',
      groupMode: 'none',
      pinnedIds: new Set(),
      projectCatalog: homeCatalog
    }).flatMap((section) => section.data.map((item) => item.row.worktreeId))
    expect(homeIds).toEqual(['wt-a', 'folder:fw-home'])

    const localGroup: ProjectGroup = {
      id: 'pg-local',
      name: 'Local',
      parentPath: '/groups/local',
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
    const served = ProjectSectionCatalogSchema.parse(
      buildMobileProjectSectionCatalog(
        [
          repo('repo-local', { projectGroupId: 'pg-local' }),
          repo('repo-ssh-hidden', { connectionId: 'ssh-box', hiddenAt: 1 })
        ],
        { projects: [], setups: [] },
        'manual'
      )
    )
    const hostFilteredCatalog = buildProjectSectionCatalog(
      served,
      [],
      [localGroup],
      ['local'],
      'manual'
    )
    const visibleIds = buildSections({
      t: (_key, fallback) => fallback,
      worktrees: [
        row('folder:fw-local', {
          repoId: 'folder-workspace:pg-local',
          workspaceKind: 'folder-workspace'
        })
      ],
      sortMode: 'manual',
      filters: { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: ['repo-ssh-hidden'] },
      search: '',
      groupMode: 'repo',
      pinnedIds: new Set(),
      projectCatalog: hostFilteredCatalog
    }).flatMap((section) => section.data.map((item) => item.row.worktreeId))
    expect(visibleIds).toEqual(['folder:fw-local'])
  })

  it('requires readable group membership before filtering folders in pre-feed fallback', () => {
    const groupA: ProjectGroup = {
      id: 'pg-a',
      name: 'Group A',
      parentPath: '/groups/a',
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
    const groupB: ProjectGroup = { ...groupA, id: 'pg-b', name: 'Group B', parentPath: '/groups/b' }
    const rows = [
      row('wt-a', { repoId: 'repo-a' }),
      row('folder:fw-a', { repoId: 'folder-workspace:pg-a', workspaceKind: 'folder-workspace' }),
      row('folder:fw-b', { repoId: 'folder-workspace:pg-b', workspaceKind: 'folder-workspace' })
    ]
    const view = {
      ...INITIAL_MOBILE_VIEW,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: ['repo-a'] }
    }
    const listPreFeedIds = (folderProjectCatalog?: {
      repos: readonly Repo[]
      projectGroups: readonly ProjectGroup[]
    }) =>
      buildPreFeedSections({
        rows,
        hostContextOf: () => ({}),
        view,
        search: '',
        repoHostIdByRepoId: new Map(),
        lastVisited: null,
        hiddenProjects: NO_HIDDEN_PROJECTS,
        folderProjectCatalog
      }).flatMap((section) => section.data.map((item) => item.row.worktreeId))

    const legacyServed = ProjectSectionCatalogSchema.parse(
      buildMobileProjectSectionCatalog([repo('repo-a')], { projects: [], setups: [] }, 'manual')
    )
    expect(hasReadableProjectGroupMembership(legacyServed)).toBe(false)
    expect(listPreFeedIds()).toEqual(['wt-a', 'folder:fw-a', 'folder:fw-b'])

    const readableRepos = [
      repo('repo-a', { projectGroupId: 'pg-a' }),
      repo('repo-b', { projectGroupId: 'pg-b' })
    ]
    const readableServed = ProjectSectionCatalogSchema.parse(
      buildMobileProjectSectionCatalog(readableRepos, { projects: [], setups: [] }, 'manual')
    )
    expect(hasReadableProjectGroupMembership(readableServed)).toBe(true)
    expect(listPreFeedIds({ repos: readableRepos, projectGroups: [groupA, groupB] })).toEqual([
      'wt-a',
      'folder:fw-a'
    ])
  })
})
