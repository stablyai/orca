import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  getDiscardAllPaths,
  getUnstageAllPaths,
  isStageableStatusEntry
} from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import {
  collectSourceControlTreeFileEntries,
  type SourceControlTreeNode
} from '../../../../../../shared/source-control/listing/source-control-tree'
import type { SourceControlSectionArea } from '../../../../../../shared/source-control/listing/source-control-section-order'

export type GitStatusSourceControlTreeNode = SourceControlTreeNode<
  GitStatusEntry,
  SourceControlSectionArea
>
export type SourceControlTreeDirectoryNode = Extract<
  GitStatusSourceControlTreeNode,
  { type: 'directory' }
>
export type BranchSourceControlTreeNode = SourceControlTreeNode<GitBranchChangeEntry, 'branch'>
export type BranchSourceControlTreeDirectoryNode = Extract<
  BranchSourceControlTreeNode,
  { type: 'directory' }
>

export type SourceControlDirectoryActionPaths = {
  stagePaths: string[]
  unstagePaths: string[]
  discardPaths: string[]
}

const directoryActionPathsCache = new WeakMap<
  SourceControlTreeDirectoryNode,
  SourceControlDirectoryActionPaths
>()

export function getSourceControlDirectoryActionPaths(
  node: SourceControlTreeDirectoryNode
): SourceControlDirectoryActionPaths {
  const cached = directoryActionPathsCache.get(node)
  if (cached) {
    return cached
  }
  const entries = collectSourceControlTreeFileEntries(node)
  const paths: SourceControlDirectoryActionPaths = {
    stagePaths: entries.filter(isStageableStatusEntry).map((entry) => entry.path),
    unstagePaths: getUnstageAllPaths(entries),
    discardPaths:
      node.area === 'unstaged' || node.area === 'untracked'
        ? getDiscardAllPaths(entries, node.area)
        : []
  }
  directoryActionPathsCache.set(node, paths)
  return paths
}
