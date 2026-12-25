import { describe, expect, it } from 'vitest'
import { NO_HIDDEN_PROJECTS } from '../../../../src/shared/project/catalog/hidden-projects'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import type { Repo } from '../../../../src/shared/repository/repo-types'
import { buildMobileProjectSectionCatalog } from '../../../../src/shared/sidebar-list/catalog/mobile-project-sections-contract'
import { ProjectSectionCatalogSchema } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { toComposedSearchQuery } from '../../../../src/shared/quick-open/quick-open-path-search'
import { agentListEntryMatches } from '../../agents/agent-list-row-text'
import { matches as botLineMatches } from '../../bots/host-bot-entries-shared'
import type { HomeAgentEntry } from '../catalog/home-worktree-info'
import {
  buildProjectSectionCatalog,
  hasReadableProjectGroupMembership
} from '../project-sections/project-section-catalog'
import { buildPreFeedSections } from '../../host-screen/sidebar-feed/host-sidebar-feed-sections'
import { narrowFeedSections } from '../../host-screen/sidebar-feed/narrow-feed-sections'
import { INITIAL_MOBILE_VIEW } from './workspace-view-settings'
import { filterWorktrees } from './workspace-row-filtering'
import { buildSections } from './workspace-list-sections'
import { buildProjectGroupSearchScope } from './workspace-list-search'
import type { Section, Worktree } from './workspace-list-types'

// macOS stores these folder names decomposed (NFD); the phone's keyboard types composed (NFC).
const NFD_CAFE = 'Cafe\u0301'
const NFC_CAFE = 'Caf\u00e9'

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

describe('phone search over decomposed host names', () => {
  it('finds a worktree whose name, branch or project is stored decomposed', () => {
    const rows = [
      row('nfd', { displayName: NFD_CAFE, branch: `feature/${NFD_CAFE}`, repo: NFD_CAFE }),
      row('other')
    ]
    const ids = (search: string) =>
      filterWorktrees(rows, NO_WORKSPACE_ROW_FILTERS, search).map((w) => w.worktreeId)

    expect(ids(NFC_CAFE)).toEqual(['nfd'])
    expect(ids('CAFÉ')).toEqual(['nfd'])
    expect(ids('cafe')).toEqual(['nfd'])
    expect(ids('other')).toEqual(['other'])
  })

  it('matches a project group named after a decomposed folder', () => {
    const group: ProjectGroup = {
      id: 'g',
      name: NFD_CAFE,
      parentPath: null,
      parentGroupId: null,
      createdFrom: 'manual',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 0,
      updatedAt: 0
    }
    const scope = buildProjectGroupSearchScope(
      [group],
      [{ id: 'r', displayName: 'r', path: '/src/r', projectGroupId: 'g' }],
      NFC_CAFE
    )

    expect([...scope.matchedGroupIds]).toEqual(['g'])
    expect(scope.matchesRow?.(row('w', { repoId: 'r' }))).toBe(true)
  })

  it('keeps rows and headers of a host feed whose names are stored decomposed', () => {
    const hostSection: Section = {
      key: 'host-1',
      title: 'Host',
      data: [{ row: row('nfd', { displayName: NFD_CAFE }), view: {} }]
    }
    const groupSection: Section = {
      key: 'group-1',
      title: NFD_CAFE,
      isProjectGroup: true,
      data: [{ row: row('other'), view: {} }]
    }

    const sections = narrowFeedSections(
      [hostSection, groupSection],
      NFC_CAFE.toLowerCase(),
      new Set(['host-1'])
    )

    expect(sections.map((section) => section.key)).toEqual(['host-1', 'group-1'])
    expect(sections[0].data.map((item) => item.row.worktreeId)).toEqual(['nfd'])
    expect(sections[1].data.map((item) => item.row.worktreeId)).toEqual(['other'])
  })

  it('matches an agent row whose workspace name is stored decomposed', () => {
    const agent: RuntimeWorktreeAgentRow = {
      paneKey: 'pane-1',
      parentPaneKey: null,
      state: 'working',
      agentType: 'claude',
      prompt: 'deploy the docs',
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: 0,
      updatedAt: 0
    }
    const entry: HomeAgentEntry = {
      worktreeId: 'w',
      workspaceName: NFD_CAFE,
      repo: NFD_CAFE,
      branch: `feature/${NFD_CAFE}`,
      agent
    }

    expect(agentListEntryMatches(entry, toComposedSearchQuery(NFC_CAFE))).toBe(true)
    expect(agentListEntryMatches(entry, toComposedSearchQuery('cafe'))).toBe(true)
    expect(agentListEntryMatches(entry, toComposedSearchQuery('missing'))).toBe(false)
  })

  it('keeps a bot workspace line whose name is stored decomposed', () => {
    const line = row('nfd', { displayName: NFD_CAFE })

    expect(botLineMatches(line, toComposedSearchQuery(NFC_CAFE))).toBe(true)
    expect(botLineMatches(line, toComposedSearchQuery('cafe'))).toBe(true)
    expect(botLineMatches(line, toComposedSearchQuery('missing'))).toBe(false)
  })

  it('still lists an empty project header whose name is stored decomposed', () => {
    const served = ProjectSectionCatalogSchema.parse(
      buildMobileProjectSectionCatalog(
        [repo('cafe', { displayName: NFD_CAFE })],
        { projects: [], setups: [] },
        'manual'
      )
    )
    const headers = buildSections({
      t: (_key, fallback) => fallback,
      worktrees: [],
      sortMode: 'manual',
      filters: NO_WORKSPACE_ROW_FILTERS,
      search: NFC_CAFE,
      groupMode: 'repo',
      pinnedIds: new Set(),
      projectCatalog: buildProjectSectionCatalog(served, [], [], null, null)
    }).map((section) => section.repo?.id ?? section.key)

    expect(headers).toEqual(['cafe'])
  })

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
      buildSections(
        (_key, fallback) => fallback,
        rows,
        'manual',
        { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds },
        '',
        'repo',
        new Set(),
        catalog
      ).flatMap((section) => section.data.map((item) => item.row.worktreeId))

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
    const homeIds = buildSections(
      (_key, fallback) => fallback,
      [
        row('wt-a', { repoId: homeRepoA }),
        row('folder:fw-home', { repoId: homeFolderRepo, workspaceKind: 'folder-workspace' })
      ],
      'manual',
      { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: [homeRepoA] },
      '',
      'none',
      new Set(),
      homeCatalog
    ).flatMap((section) => section.data.map((item) => item.row.worktreeId))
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
    const visibleIds = buildSections(
      (_key, fallback) => fallback,
      [
        row('folder:fw-local', {
          repoId: 'folder-workspace:pg-local',
          workspaceKind: 'folder-workspace'
        })
      ],
      'manual',
      { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds: ['repo-ssh-hidden'] },
      '',
      'repo',
      new Set(),
      hostFilteredCatalog
    ).flatMap((section) => section.data.map((item) => item.row.worktreeId))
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
