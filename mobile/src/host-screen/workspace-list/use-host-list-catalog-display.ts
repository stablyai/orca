import { useMemo } from 'react'
import { isBotsListRow } from '../../bots/use-mobile-bots-list-parts'
import type { HostScreenController } from '../use-host-screen-controller'
import {
  worktreeDisplayAdmitted,
  worktreeDisplayComplete,
  worktreeDisplayEmpty
} from '../catalog/host-worktree-display'
import { hostCatalogDependencies } from './host-catalog-dependencies'
import { hostSectionCounts } from './host-section-counts'

export function useHostListCatalogDisplay(controller: HostScreenController) {
  const { catalog, state, sectionsResult, feed } = controller
  const { rawSections, sections } = sectionsResult
  const display = state.worktreeDisplay
  const repos = state.desktopRepos
  const groups = state.servedProjectSections?.projectGroups ?? state.hostProjectGroups
  const dependencies = useMemo(
    () => hostCatalogDependencies(display, repos),
    [display.listing, repos]
  )
  const sectionCounts = useMemo(
    () =>
      catalog.hosted
        ? hostSectionCounts({
            sections: rawSections,
            display,
            repos,
            groups,
            dependencies,
            filters: state.view.filters,
            feed: feed !== null
          })
        : new Map(
            rawSections.map((section) => [section.key, section.count ?? section.data.length])
          ),
    [catalog.hosted, dependencies, display, feed, groups, rawSections, repos, state.view.filters]
  )
  const visibleWorkspaceRows = useMemo(
    () =>
      sections.reduce(
        (total, section) => total + section.data.filter(({ view }) => !isBotsListRow(view)).length,
        0
      ),
    [sections]
  )
  const complete = !feed && worktreeDisplayComplete(display) && dependencies.mismatched.size === 0
  const noFilterMatches =
    (state.search !== '' || controller.activeFilterCount > 0) && display.rows.length > 0
  return {
    display,
    dependencies,
    sectionCounts,
    admitted: worktreeDisplayAdmitted(display),
    loadingAboveRows: catalog.hosted && catalog.phase === 'loading' && visibleWorkspaceRows === 0,
    allowEmpty: complete && (worktreeDisplayEmpty(display) || noFilterMatches),
    visibleWorkspaceRows
  }
}
