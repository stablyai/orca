import { orderMainWorktreeFirst } from '../../../../src/shared/sidebar-list/sections/section-order'
import { withFolderWorkspacesLast } from './folder-workspace-lane-order'
import * as nameSearch from '#shared/palette-match/name-search-match'
import {
  buildWorktreeOccurrencePlan,
  type WorktreeOccurrenceSection
} from '../../../../src/shared/sidebar-list/lineage/worktree-occurrence-plan'
import type { WorkspaceStatusDefinition } from '../../../../src/shared/worktree/types'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../src/shared/workspace/status/workspace-status-defaults'
import {
  getMobileOccurrenceRows,
  getMobileWorkspaceLineageChildren,
  type MobileLineageScope
} from '../agent-lineage/mobile-workspace-lineage'
import { prStatusLanes, workspaceStatusLanes } from './workspace-list-status-lanes'
import type { FilterState, Section, SectionRepo, Worktree } from './workspace-list-types'
import type {
  WorkspaceGroupBy,
  WorkspaceSortBy
} from '../../../../src/shared/workspace-view/workspace-view-options'
import { hostSortsByStamps, sortWorktrees } from './workspace-list-ordering'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import { NO_WORKTREE_HOST_CONTEXT } from '../row-presentation/worktree-host-context-labels'
import type { WorktreeHostContextOf } from '../row-presentation/worktree-host-context-labels'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  buildProjectGroupingIndex,
  buildProjectSections,
  getProjectGroupingForRepo
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  indexHiddenProjects,
  isRepoHidden,
  withoutHiddenFilterRepoIds
} from '../../../../src/shared/project/catalog/hidden-projects'
import { filterWorktrees, phoneHiddenRowChecks } from './workspace-row-filtering'
import { buildSectionRepoMap } from './section-repo-map'
import {
  NO_PROJECT_SECTION_CATALOG,
  type ProjectSectionCatalog
} from '../project-sections/project-section-catalog'
import { withoutUnlistedHostPlaceholders } from '../project-sections/projects-listed-elsewhere'
import { translateWorkspaceStatusLabel, workspaceGroupLabels } from './workspace-status-label'
import { keepHiddenRowsBelowFolders } from '../../../../src/shared/sidebar-list/folders/folder-workspace-occurrences'
import {
  placeInProjectGroupTree,
  planProjectGroupTree,
  bindGroupFolderRows,
  type GroupTreePlacement
} from '../project-sections/project-group-tree-sections'
import { buildProjectGroupSearchScope, EMPTY_COLLAPSED_GROUPS } from './workspace-list-search'

// A section before lineage expansion: host rows only, no per-row view yet.
type PlannedSection = Omit<Section, 'data'> & { data: Worktree[] }

function makeSection(
  key: string,
  title: string,
  data: readonly Worktree[],
  decoration: { icon?: 'pin'; repo?: SectionRepo } = {}
): PlannedSection {
  return {
    key,
    title,
    ...(decoration.icon ? { icon: decoration.icon } : {}),
    ...(decoration.repo ? { repo: decoration.repo } : {}),
    data: [...data]
  }
}

export function isWorktreePinned(w: Worktree, localPins: Set<string>): boolean {
  // localPins has only this computer's rows, and a server's copy can share their id.
  return w.isPinned || (!w.hostId?.startsWith('runtime:') && localPins.has(w.worktreeId))
}

type MobileWorkspacePlanOptions = {
  t: Translate
  worktrees: Worktree[]
  sortMode: WorkspaceSortBy
  filters: FilterState
  /** A prepared query is searched as given: its caller decides on typo recovery. */
  search: string | nameSearch.NameSearchQuery | null
  groupMode: WorkspaceGroupBy
  pinnedIds: Set<string>
  projectCatalog?: ProjectSectionCatalog
  includeEmptyProjects?: boolean
  workspaceStatuses?: readonly WorkspaceStatusDefinition[]
  showPinnedInGroups?: boolean
  repoHostIdByRepoId?: ReadonlyMap<string, ExecutionHostId>
  lineageStores?: Parameters<typeof getMobileWorkspaceLineageChildren>[1]
  lineageScopeOf?: (row: Worktree) => MobileLineageScope | undefined
}

export function buildMobileWorkspacePlan({
  t,
  worktrees,
  sortMode,
  filters,
  search,
  groupMode,
  pinnedIds,
  projectCatalog = NO_PROJECT_SECTION_CATALOG,
  includeEmptyProjects = true,
  workspaceStatuses = DEFAULT_WORKSPACE_STATUSES,
  showPinnedInGroups = false,
  repoHostIdByRepoId = new Map(),
  lineageStores,
  lineageScopeOf
}: MobileWorkspacePlanOptions) {
  const groupLabels = workspaceGroupLabels(t)
  const scopeGroups = groupMode === 'repo' ? projectCatalog.projectGroups : []
  const hiddenProjects = indexHiddenProjects(projectCatalog.repos, LOCAL_EXECUTION_HOST_ID)
  const listedFilterIds = withoutHiddenFilterRepoIds(filters.filterRepoIds, hiddenProjects)
  const childrenByParentIdentity = getMobileWorkspaceLineageChildren(
    worktrees,
    lineageStores,
    listedFilterIds,
    undefined,
    lineageScopeOf
  )
  const representedRepoIds = new Set(worktrees.map((w) => w.repoId))
  const hiddenRows = phoneHiddenRowChecks(repoHostIdByRepoId, hiddenProjects)
  const searchWith = (query: nameSearch.NameSearchQuery | null) => {
    const groupSearch = buildProjectGroupSearchScope(scopeGroups, projectCatalog.repos, query)
    const listRows = (rowFilters: FilterState, rowQuery: nameSearch.NameSearchQuery | null) =>
      filterWorktrees(
        worktrees,
        rowFilters,
        rowQuery,
        repoHostIdByRepoId,
        hiddenProjects,
        childrenByParentIdentity,
        groupSearch.matchesRow
      )
    const filtered = listRows(filters, query)
    // Same Recent ranking as the desktop: a hidden default-branch checkout's chats still count.
    let activityOnlyItems: Worktree[] = []
    if (
      groupMode === 'repo' &&
      projectCatalog.projectOrderBy === 'recent' &&
      filters.hideDefaultBranchWorkspace
    ) {
      const listed = new Set(filtered)
      activityOnlyItems = listRows({ ...filters, hideDefaultBranchWorkspace: false }, null).filter(
        (w) => !listed.has(w) && hiddenRows.isShownDefaultBranch(w)
      )
    }
    // An empty project lists when its name or its group matches.
    const listsPlaceholder = (repo: SectionRepo) =>
      !representedRepoIds.has(repo.id) &&
      !isRepoHidden(repo) &&
      (listedFilterIds.length === 0 || listedFilterIds.includes(repo.id)) &&
      (!query ||
        groupSearch.matchesRepoName(repo) ||
        (repo.projectGroupId != null && groupSearch.matchedGroupIds.has(repo.projectGroupId)))
    return { query, filtered, activityOnlyItems, listsPlaceholder }
  }
  const repoMap = buildSectionRepoMap(projectCatalog.repos, worktrees, t)
  const projectIndex = buildProjectGroupingIndex(projectCatalog.grouping ?? undefined)
  const planWith = ({
    query,
    filtered,
    activityOnlyItems,
    listsPlaceholder
  }: ReturnType<typeof searchWith>) => {
    const sorted = sortWorktrees(filtered, sortMode, Date.now(), hostSortsByStamps(worktrees))
    const visibleRows = hiddenProjects.any
      ? keepHiddenRowsBelowFolders({
          rows: sorted,
          folderRows: filtered.filter((w) => w.workspaceKind === 'folder-workspace'),
          childrenByParentIdentity,
          identityOf: getWorktreeRowIdentity,
          ...hiddenRows
        })
      : sorted
    let groupTreePlacements = new Map<string, GroupTreePlacement>()
    const occurrencePlan = buildWorktreeOccurrencePlan({
      rows: visibleRows,
      childrenByParentIdentity,
      identityOf: getWorktreeRowIdentity,
      isPinned: (worktree) => isWorktreePinned(worktree, pinnedIds),
      duplicatePinned: showPinnedInGroups,
      owningSectionOf: (worktree) =>
        getProjectGroupingForRepo(worktree.repoId, repoMap, projectIndex),
      projectIdOf: (worktree) => worktree.repoId,
      sectionsOf: ({ pinned, natural: canonicalGroupWorktrees, displayRootByIdentity }) => {
        const sections: PlannedSection[] = []
        if (pinned.length > 0) {
          const pinnedRows = withFolderWorkspacesLast(pinned)
          sections.push(makeSection('pinned', groupLabels.pinned, pinnedRows, { icon: 'pin' }))
        }
        if (groupMode === 'none') {
          if (canonicalGroupWorktrees.length > 0) {
            sections.push(
              makeSection('all', groupLabels.all, withFolderWorkspacesLast(canonicalGroupWorktrees))
            )
          }
        } else if (groupMode === 'repo') {
          const folderLane = bindGroupFolderRows(
            canonicalGroupWorktrees,
            projectCatalog.projectGroups,
            (w) => displayRootByIdentity.get(getWorktreeRowIdentity(w)) ?? w,
            childrenByParentIdentity,
            hiddenRows.isHidden,
            repoMap
          )
          const placeholderRepoIds = withoutUnlistedHostPlaceholders(
            (includeEmptyProjects ? projectCatalog.repos : []).filter(listsPlaceholder),
            folderLane.projectRows,
            (w) => folderLane.groupingRootOf(w).repoId,
            projectCatalog.unlistedHostIds,
            (repoId) => getProjectGroupingForRepo(repoId, repoMap, projectIndex).key
          ).map((repo) => repo.id)
          const projectSections = buildProjectSections({
            items: folderLane.projectRows,
            repoIdOf: (w) => w.repoId,
            displayRepoIdOf: (w) => folderLane.groupingRootOf(w).repoId,
            repoMap,
            projectIndex,
            placeholderRepoIds,
            repoOrder: projectCatalog.repoOrder,
            projectOrderBy: projectCatalog.projectOrderBy,
            activityOnlyItems
          })
          const projectSection = ([
            key,
            { label, items, repo }
          ]: (typeof projectSections)[number]) => {
            const shown = items.filter((w) => !folderLane.bound.has(w))
            return {
              ...makeSection(key, label, orderMainWorktreeFirst(shown, sortMode), { repo }),
              ...(shown.length < items.length ? { count: items.length } : {})
            }
          }
          const tree = planProjectGroupTree({
            entries: projectSections,
            catalog: projectCatalog,
            folderRowsByGroupId: folderLane.folderRowsByGroupId,
            activityOnlyItems,
            repoMap,
            narrowed: !includeEmptyProjects || query !== null || listedFilterIds.length > 0,
            projectSection,
            groupSection: (key, title, rows) =>
              makeSection(key, title, withFolderWorkspacesLast(rows))
          })
          groupTreePlacements = tree.placements
          sections.push(...tree.sections)
        } else if (groupMode === 'workspace-status') {
          for (const lane of workspaceStatusLanes(canonicalGroupWorktrees, workspaceStatuses)) {
            const title = translateWorkspaceStatusLabel(lane.status, t)
            sections.push(makeSection(lane.key, title, withFolderWorkspacesLast(lane.items)))
          }
        } else if (groupMode === 'pr-status') {
          for (const lane of prStatusLanes(canonicalGroupWorktrees)) {
            const title = groupLabels[lane.group]
            sections.push(makeSection(lane.key, title, withFolderWorkspacesLast(lane.items)))
          }
        }
        return sections.map((section): PlannedSection & WorktreeOccurrenceSection<Worktree> => ({
          ...section,
          items: section.data,
          placement: section.key === 'pinned' ? 'pinned' : 'natural'
        }))
      }
    })
    return {
      occurrencePlan,
      render: (
        collapsed: ReadonlySet<string>,
        hostContextOf: WorktreeHostContextOf = NO_WORKTREE_HOST_CONTEXT
      ): Section[] => {
        // Search expands collapsed project groups and lineage trees so matching items remain visible.
        const eff = query ? EMPTY_COLLAPSED_GROUPS : collapsed
        return occurrencePlan.sections.flatMap(({ items: _i, placement: _p, ...section }) => {
          const data = getMobileOccurrenceRows(occurrencePlan, section.key, eff, hostContextOf)
          const listed = placeInProjectGroupTree(
            { ...section, data },
            groupTreePlacements.get(section.key),
            eff
          )
          return listed ? [listed] : []
        })
      }
    }
  }
  if (typeof search !== 'string') {
    return planWith(searchWith(search))
  }
  const exactQuery = nameSearch.prepareNameSearchQuery(search)
  const exactPlan = planWith(searchWith(exactQuery))
  // Typo recovery only once the exact search lists nothing: rows, groups and empty projects as drawn.
  const typoQuery = exactQuery && nameSearch.withNameSearchTypos(exactQuery)
  return !typoQuery || exactPlan.render(EMPTY_COLLAPSED_GROUPS).length > 0
    ? exactPlan
    : planWith(searchWith(typoQuery))
}

export function buildSections(options: MobileWorkspacePlanOptions): Section[] {
  return buildMobileWorkspacePlan(options).render(EMPTY_COLLAPSED_GROUPS)
}
