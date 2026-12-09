import { useMemo } from 'react'
import { withoutProjectsListedElsewhere } from './project-sections/projects-listed-elsewhere'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { WorkspaceStatusDefinition } from '../../../src/shared/worktree/types'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type {
  WorkspaceGroupBy,
  WorkspaceSortBy
} from '../../../src/shared/workspace-view/workspace-view-options'
import {
  buildMobileWorkspacePlan,
  type ProjectSectionCatalog
} from './workspace-list/workspace-list-sections'
import { buildSectionRepoMap } from './workspace-list/section-repo-map'
import type {
  FilterState,
  Section,
  SectionRepo,
  Worktree
} from './workspace-list/workspace-list-types'
import { buildFilterRepos, type WorkspaceSectionRepo } from './repositories/workspace-filter-repos'
import type { WorktreeHostContextOf } from './row-presentation/worktree-host-context-labels'
import type { MobileLineageStores } from './agent-lineage/mobile-workspace-lineage'

export function useWorkspaceSections(args: {
  displayWorktrees: Worktree[]
  /** Every row the host has, including those listed elsewhere (a Bots section); defaults to displayWorktrees. */
  allHostRows?: readonly Worktree[]
  hostContextOf: WorktreeHostContextOf
  sortMode: WorkspaceSortBy
  filters: FilterState
  search: string
  groupMode: WorkspaceGroupBy
  pinnedIds: Set<string>
  showPinnedInGroups: boolean
  /** Desktop setting: each project's default branch sorts first in its project. */
  pinDefaultBranchToProject: boolean
  projectCatalog: ProjectSectionCatalog
  /** Every catalog repo on every host, which is what the desktop's filter lists. */
  filterCatalogRepos: readonly SectionRepo[]
  collapsedGroups: Set<string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  /** Each repo's host, for rows that predate their own hostId. */
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  /** The stores the list spans, so a parent on another machine nests its children. */
  lineageStores?: MobileLineageStores
}): {
  sections: Section[]
  rawSections: Section[]
  uniqueRepos: WorkspaceSectionRepo[]
  repoById: ReadonlyMap<string, SectionRepo>
} {
  const t = useMobileTranslation()
  const {
    displayWorktrees,
    allHostRows,
    hostContextOf,
    sortMode,
    filters,
    search,
    groupMode,
    pinnedIds,
    showPinnedInGroups,
    pinDefaultBranchToProject,
    projectCatalog,
    filterCatalogRepos,
    collapsedGroups,
    workspaceStatuses,
    repoHostIdByRepoId,
    lineageStores
  } = args

  const uniqueRepos = useMemo(
    () => buildFilterRepos(filterCatalogRepos, displayWorktrees, t),
    [filterCatalogRepos, displayWorktrees, t]
  )

  const repoById = useMemo(
    () => buildSectionRepoMap(projectCatalog.repos, displayWorktrees, t),
    [projectCatalog.repos, displayWorktrees, t]
  )

  const plan = useMemo(
    () =>
      buildMobileWorkspacePlan(
        t,
        displayWorktrees,
        sortMode,
        filters,
        search,
        groupMode,
        pinnedIds,
        withoutProjectsListedElsewhere(projectCatalog, displayWorktrees, allHostRows),
        workspaceStatuses,
        undefined,
        showPinnedInGroups,
        repoHostIdByRepoId,
        lineageStores,
        pinDefaultBranchToProject
      ),
    [
      repoHostIdByRepoId,
      lineageStores,
      displayWorktrees,
      allHostRows,
      sortMode,
      filters,
      search,
      groupMode,
      pinnedIds,
      projectCatalog,
      workspaceStatuses,
      showPinnedInGroups,
      pinDefaultBranchToProject,
      t
    ]
  )

  const rawSections = useMemo(
    () => plan.render(collapsedGroups, hostContextOf),
    [plan, collapsedGroups, hostContextOf]
  )

  const isSearching = search.trim().length > 0
  const sections = useMemo(
    () =>
      isSearching
        ? rawSections
        : rawSections.map((s) => ({
            ...s,
            data: collapsedGroups.has(s.key) ? [] : s.data
          })),
    [rawSections, collapsedGroups, isSearching]
  )

  return { sections, rawSections, uniqueRepos, repoById }
}
