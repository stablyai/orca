import { useMemo } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { SidebarOccurrencePlan } from '#shared/sidebar-list/hosts/sidebar-row-host'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { ProjectWindowScope } from '../../../../../../shared/sidebar-list/project-window-scope'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { applySidebarWindowMarkers } from '../../../../../../shared/sidebar-list/windows/sidebar-window-markers'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectDrawsWorktreeCardTree } from '@/store/appearance/worktree-card-style'
import { markUnfoldableProjects, toCompactTreeRows } from './compact-tree-rows'
import { getRenderedProjectCollapseKeys } from './project-collapse-all'

export function useMarkedSidebarRows(
  rowModel: {
    readonly occurrencePlan: SidebarOccurrencePlan
    readonly sectionRows: HostSectionRow[]
    readonly hostOptions: readonly { readonly id: string; readonly label: string }[]
    readonly effectiveCollapsedGroups: ReadonlySet<string>
  },
  args: {
    readonly visibleWorktrees: readonly Worktree[]
    readonly groupBy: WorktreeGroupBy
    readonly repoMap: ReadonlyMap<string, Repo>
    readonly repos: readonly Repo[]
    readonly hasFilters: boolean
    readonly hidePoppedOut?: boolean
    readonly projectWindowScope?: ProjectWindowScope | null
  }
): {
  readonly markedSectionRows: HostSectionRow[]
  readonly projectCollapseKeys: string[]
} {
  const {
    visibleWorktrees,
    groupBy,
    repoMap,
    repos,
    hasFilters,
    hidePoppedOut,
    projectWindowScope
  } = args
  const ownershipIndex = useWindowOwnershipIndex()
  const thisWindowKey = currentWindowKey()
  const hostLabelById = useMemo(
    () => new Map(rowModel.hostOptions.map((host) => [host.id, host.label])),
    [rowModel.hostOptions]
  )
  const effectiveHidePoppedOut =
    hidePoppedOut === true &&
    canHidePoppedOut({ effectiveWindowKey: thisWindowKey, projectScope: projectWindowScope })
  const compactTree = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawsWorktreeCardTree
  )
  const windowRows = useMemo(
    () =>
      projectWindowScope
        ? rowModel.sectionRows
        : applySidebarWindowMarkers({
            rows: rowModel.sectionRows,
            visibleWorktrees,
            groupBy,
            thisWindowKey,
            ownership: ownershipIndex,
            repoMap,
            repos,
            hostLabelById,
            collapsedGroups: rowModel.effectiveCollapsedGroups,
            hasFilters,
            hidePoppedOut: effectiveHidePoppedOut
          }),
    [
      projectWindowScope,
      rowModel.sectionRows,
      rowModel.effectiveCollapsedGroups,
      visibleWorktrees,
      groupBy,
      thisWindowKey,
      ownershipIndex,
      repoMap,
      repos,
      hostLabelById,
      hasFilters,
      effectiveHidePoppedOut
    ]
  )
  const markedSectionRows = useMemo(
    () =>
      compactTree && groupBy === 'repo'
        ? toCompactTreeRows(markUnfoldableProjects(windowRows, rowModel.occurrencePlan))
        : windowRows,
    [compactTree, groupBy, rowModel.occurrencePlan, windowRows]
  )
  const projectCollapseKeys = useMemo(
    () =>
      projectWindowScope || groupBy !== 'repo'
        ? []
        : getRenderedProjectCollapseKeys(markedSectionRows),
    [groupBy, markedSectionRows, projectWindowScope]
  )
  return { markedSectionRows, projectCollapseKeys }
}
