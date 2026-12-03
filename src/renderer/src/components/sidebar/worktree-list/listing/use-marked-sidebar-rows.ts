import { useMemo } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { applySidebarWindowMarkers } from '../../../../../../shared/sidebar-list/windows/sidebar-window-markers'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getRenderedProjectCollapseKeys } from './project-collapse-all'

export function useMarkedSidebarRows(
  rowModel: {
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
  }
): { readonly markedSectionRows: HostSectionRow[]; readonly projectCollapseKeys: string[] } {
  const { visibleWorktrees, groupBy, repoMap, repos, hasFilters } = args
  const ownershipIndex = useWindowOwnershipIndex()
  const thisWindowKey = currentWindowKey()
  const hostLabelById = useMemo(
    () => new Map(rowModel.hostOptions.map((host) => [host.id, host.label])),
    [rowModel.hostOptions]
  )
  const markedSectionRows = useMemo(
    () =>
      applySidebarWindowMarkers({
        rows: rowModel.sectionRows,
        visibleWorktrees,
        groupBy,
        thisWindowKey,
        ownership: ownershipIndex,
        repoMap,
        repos,
        hostLabelById,
        collapsedGroups: rowModel.effectiveCollapsedGroups,
        hasFilters
      }),
    [
      rowModel.sectionRows,
      rowModel.effectiveCollapsedGroups,
      visibleWorktrees,
      groupBy,
      thisWindowKey,
      ownershipIndex,
      repoMap,
      repos,
      hostLabelById,
      hasFilters
    ]
  )
  const projectCollapseKeys = useMemo(
    () => (groupBy === 'repo' ? getRenderedProjectCollapseKeys(markedSectionRows) : []),
    [groupBy, markedSectionRows]
  )
  return { markedSectionRows, projectCollapseKeys }
}
