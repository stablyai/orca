import React from 'react'
import type { GitStagingArea } from '../../../../../../shared/git/status/git-status-types'
import type { CombinedDiffFileTreeMode } from '../resolve-changes/combined-diff-section-identity'
import {
  resolveCombinedDiffTreeView,
  type CombinedDiffTreeGroup,
  type CombinedDiffTreeNode
} from './combined-diff-file-tree-model'

export type CombinedDiffTreeView = ReturnType<typeof resolveCombinedDiffTreeView>

const NO_VIEWED_SECTION_KEYS: ReadonlySet<string> = new Set()

export function useCombinedDiffTreeViews({
  uncommittedTreeGroups,
  branchTreeRoots,
  collapsedDirectoryKeys,
  includeViewed,
  mode,
  viewedSectionKeys
}: {
  uncommittedTreeGroups: readonly CombinedDiffTreeGroup[]
  branchTreeRoots: readonly CombinedDiffTreeNode[]
  collapsedDirectoryKeys: ReadonlySet<string>
  includeViewed: boolean
  mode: CombinedDiffFileTreeMode
  viewedSectionKeys: ReadonlySet<string>
}): {
  uncommittedViewsByArea: ReadonlyMap<GitStagingArea, CombinedDiffTreeView>
  branchView: CombinedDiffTreeView
} {
  // Include Viewed ignores viewed state, so section loads and viewed toggles must not re-flatten the tree.
  const effectiveViewedSectionKeys = includeViewed ? NO_VIEWED_SECTION_KEYS : viewedSectionKeys
  const uncommittedViewsByArea = React.useMemo(() => {
    const views = new Map<GitStagingArea, CombinedDiffTreeView>()
    for (const group of uncommittedTreeGroups) {
      views.set(
        group.area,
        resolveCombinedDiffTreeView({
          roots: group.roots,
          collapsedDirectoryKeys,
          includeViewed,
          mode,
          viewedSectionKeys: effectiveViewedSectionKeys
        })
      )
    }
    return views
  }, [
    collapsedDirectoryKeys,
    effectiveViewedSectionKeys,
    includeViewed,
    mode,
    uncommittedTreeGroups
  ])
  const branchView = React.useMemo(
    () =>
      resolveCombinedDiffTreeView({
        roots: branchTreeRoots,
        collapsedDirectoryKeys,
        includeViewed,
        mode,
        viewedSectionKeys: effectiveViewedSectionKeys
      }),
    [branchTreeRoots, collapsedDirectoryKeys, effectiveViewedSectionKeys, includeViewed, mode]
  )
  return { uncommittedViewsByArea, branchView }
}
