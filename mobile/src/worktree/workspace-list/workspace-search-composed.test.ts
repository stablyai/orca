import { describe, expect, it } from 'vitest'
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
import { buildProjectSectionCatalog } from '../project-sections/project-section-catalog'
import { narrowFeedSections } from '../../host-screen/sidebar-feed/narrow-feed-sections'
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
})
