import React from 'react'
import type { GitStagingArea } from '../../../../../../shared/git/status/git-status-types'
import type { CombinedDiffFileTreeMode } from '../resolve-changes/combined-diff-section-identity'
import {
  resolveCombinedDiffTreeView,
  type CombinedDiffTreeGroup,
  type CombinedDiffTreeNode
} from './combined-diff-file-tree-model'

export type CombinedDiffTreeView = ReturnType<typeof resolveCombinedDiffTreeView>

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
  // Depend on viewed keys only while they hide files, so section loads cannot re-flatten the default tree.
  const hiddenSectionKeys = includeViewed ? null : viewedSectionKeys
  const uncommittedViewsByArea = React.useMemo(() => {
    const views = new Map<GitStagingArea, CombinedDiffTreeView>()
    for (const group of uncommittedTreeGroups) {
      views.set(
        group.area,
        resolveCombinedDiffTreeView({
          roots: group.roots,
          collapsedDirectoryKeys,
          mode,
          hiddenSectionKeys
        })
      )
    }
    return views
  }, [collapsedDirectoryKeys, hiddenSectionKeys, mode, uncommittedTreeGroups])
  const branchView = React.useMemo(
    () =>
      resolveCombinedDiffTreeView({
        roots: branchTreeRoots,
        collapsedDirectoryKeys,
        mode,
        hiddenSectionKeys
      }),
    [branchTreeRoots, collapsedDirectoryKeys, hiddenSectionKeys, mode]
  )
  return { uncommittedViewsByArea, branchView }
}
