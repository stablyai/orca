import { orderMainWorktreeFirst } from '../../../../src/shared/sidebar-list/sections/section-order'
import { withFolderWorkspacesLast } from './folder-workspace-lane-order'
import { prGroupOfPsLinkedPR } from '../../../../src/shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  buildWorktreeOccurrencePlan,
  type WorktreeOccurrenceSection
} from '../../../../src/shared/sidebar-list/lineage/worktree-occurrence-plan'
import type { WorkspaceStatusDefinition } from '../../../../src/shared/worktree/types'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey,
  withDefaultWorkspaceStatuses
} from '../../../../src/shared/workspace/status/workspace-statuses'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../src/shared/workspace/status/workspace-status-defaults'
import {
  getMobileOccurrenceRows,
  getMobileWorkspaceLineageChildren,
  type MobileLineageScope
} from '../agent-lineage/mobile-workspace-lineage'
import {
  getPRLaneKey,
  PR_GROUP_ORDER
} from '../../../../src/shared/workspace-view/workspace-pr-groups'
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
  search: string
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
  const query = search.trim().toLowerCase()
  const scopeGroups = groupMode === 'repo' ? projectCatalog.projectGroups : []
  const groupSearch = buildProjectGroupSearchScope(scopeGroups, projectCatalog.repos, query)
  const hiddenProjects = indexHiddenProjects(projectCatalog.repos, LOCAL_EXECUTION_HOST_ID)
  const listedFilterIds = withoutHiddenFilterRepoIds(filters.filterRepoIds, hiddenProjects)
  const childrenByParentIdentity = getMobileWorkspaceLineageChildren(
    worktrees,
    lineageStores,
    listedFilterIds,
    undefined,
    lineageScopeOf
  )
  const listRows = (rowFilters: FilterState, rowSearch = '') =>
    filterWorktrees(
      worktrees,
      rowFilters,
      rowSearch,
      repoHostIdByRepoId,
      hiddenProjects,
      childrenByParentIdentity,
      groupSearch.matchesRow
    )
  const filtered = listRows(filters, search)
  const hiddenRows = phoneHiddenRowChecks(repoHostIdByRepoId, hiddenProjects)
  // Same Recent ranking as the desktop: a hidden default-branch checkout's chats still count.
  let activityOnlyItems: Worktree[] = []
  if (
    groupMode === 'repo' &&
    projectCatalog.projectOrderBy === 'recent' &&
    filters.hideDefaultBranchWorkspace
  ) {
    const listed = new Set(filtered)
    activityOnlyItems = listRows({ ...filters, hideDefaultBranchWorkspace: false }).filter(
      (w) => !listed.has(w) && hiddenRows.isShownDefaultBranch(w)
    )
  }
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
  const repoMap = buildSectionRepoMap(projectCatalog.repos, worktrees, t)
  const projectIndex = buildProjectGroupingIndex(projectCatalog.grouping ?? undefined)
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
        const representedRepoIds = new Set(worktrees.map((w) => w.repoId))
        const placeholderRepoIds = withoutUnlistedHostPlaceholders(
          (includeEmptyProjects ? projectCatalog.repos : []).filter(
            (repo) =>
              !representedRepoIds.has(repo.id) &&
              !isRepoHidden(repo) &&
              (listedFilterIds.length === 0 || listedFilterIds.includes(repo.id)) &&
              (!query ||
                groupSearch.matchesRepoName(repo) ||
                (repo.projectGroupId != null &&
                  groupSearch.matchedGroupIds.has(repo.projectGroupId)))
          ),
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
        const listedProjectSections = includeEmptyProjects ? projectSections : []
        const groupActivityItems = includeEmptyProjects ? activityOnlyItems : [...activityOnlyItems]
        if (!includeEmptyProjects) {
          for (const entry of projectSections) {
            if (entry[1].items.some((w) => !folderLane.bound.has(w))) {
              listedProjectSections.push(entry)
            } else {
              groupActivityItems.push(...(entry[1].activityItems ?? entry[1].items))
            }
          }
        }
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
          entries: listedProjectSections,
          catalog: projectCatalog,
          folderRowsByGroupId: folderLane.folderRowsByGroupId,
          activityOnlyItems: groupActivityItems,
          repoMap,
          narrowed: !includeEmptyProjects || query.length > 0 || listedFilterIds.length > 0,
          projectSection,
          groupSection: (key, title, rows) =>
            makeSection(key, title, withFolderWorkspacesLast(rows))
        })
        groupTreePlacements = tree.placements
        sections.push(...tree.sections)
      } else if (groupMode === 'workspace-status') {
        const renderableWorkspaceStatuses = withDefaultWorkspaceStatuses(workspaceStatuses)
        const byStatus = new Map<string, Worktree[]>()
        for (const w of canonicalGroupWorktrees) {
          const key = getWorkspaceStatus(w, renderableWorkspaceStatuses)
          const list = byStatus.get(key) ?? []
          list.push(w)
          byStatus.set(key, list)
        }
        for (const status of renderableWorkspaceStatuses) {
          const items = byStatus.get(status.id)
          if (items?.length) {
            sections.push(
              makeSection(
                getWorkspaceStatusGroupKey(status.id),
                translateWorkspaceStatusLabel(status, t),
                withFolderWorkspacesLast(items)
              )
            )
          }
        }
      } else if (groupMode === 'pr-status') {
        const byGroup = new Map<string, Worktree[]>()
        for (const w of canonicalGroupWorktrees) {
          const key = prGroupOfPsLinkedPR(w.linkedPR)
          const list = byGroup.get(key)
          if (list) {
            list.push(w)
          } else {
            byGroup.set(key, [w])
          }
        }
        for (const groupKey of PR_GROUP_ORDER) {
          const items = byGroup.get(groupKey)
          if (items && items.length > 0) {
            sections.push(
              makeSection(
                getPRLaneKey(groupKey),
                groupLabels[groupKey],
                withFolderWorkspacesLast(items)
              )
            )
          }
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

export function buildSections(options: MobileWorkspacePlanOptions): Section[] {
  return buildMobileWorkspacePlan(options).render(EMPTY_COLLAPSED_GROUPS)
}
