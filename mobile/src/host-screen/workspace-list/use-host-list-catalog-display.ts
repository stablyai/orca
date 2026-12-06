import { useMemo } from 'react'
import { isBotsListRow } from '../../bots/use-mobile-bots-list-parts'
import {
  selectHostWorkspaceListState,
  type HostWorkspaceListStateInput
} from '../../worktree/execution-hosts/host-workspace-list-state'
import type { HostScreenController } from '../use-host-screen-controller'
import { worktreeDisplayAdmitted } from '../catalog/host-worktree-display'
import { hostCatalogCanProveEmpty } from './host-catalog-dependencies'
import { hostSectionCounts } from './host-section-counts'

export function useHostListCatalogDisplay(controller: HostScreenController) {
  const { catalog, state, sectionsResult, feed } = controller
  const { rawSections, sections } = sectionsResult
  const display = state.worktreeDisplay
  const dependencies = state.catalogDependencies
  const sectionCounts = useMemo(
    () =>
      catalog.hosted
        ? hostSectionCounts({
            sections: rawSections,
            display,
            dependencies,
            filters: state.view.filters,
            feed: feed !== null
          })
        : new Map(
            rawSections.map((section) => [section.key, section.count ?? section.data.length])
          ),
    [catalog.hosted, dependencies, display, feed, rawSections, state.view.filters]
  )
  const visibleWorkspaceRows = useMemo(
    () =>
      sections.reduce(
        (total, section) => total + section.data.filter(({ view }) => !isBotsListRow(view)).length,
        0
      ),
    [sections]
  )
  const hasMatchingRows = rawSections.some((section) =>
    section.data.some(({ view }) => !isBotsListRow(view))
  )
  const filtered = state.search.trim() !== '' || controller.activeFilterCount > 0
  const listStateInput: HostWorkspaceListStateInput = {
    connState: controller.connState,
    connectionVerdict: controller.connectionVerdict,
    worktreesLoaded: worktreeDisplayAdmitted(display),
    displayCount: catalog.hosted ? visibleWorkspaceRows : controller.displayWorktrees.length,
    sectionCount: catalog.hosted ? visibleWorkspaceRows : sections.length,
    catalogError: display.failure?.code ?? null,
    fetching: catalog.hosted ? catalog.phase === 'loading' : undefined,
    allowEmpty: catalog.hosted
      ? !feed &&
        !hasMatchingRows &&
        hostCatalogCanProveEmpty(display, dependencies, state.view.filters, filtered)
      : undefined
  }
  return {
    display,
    dependencies,
    sectionCounts,
    listStateInput,
    loadingAboveRows: catalog.hosted && selectHostWorkspaceListState(listStateInput) === 'loading'
  }
}
