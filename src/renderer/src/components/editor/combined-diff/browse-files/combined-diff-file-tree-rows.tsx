import React from 'react'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import type {
  CombinedDiffFileTreeEntry,
  CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'
import {
  CombinedDiffFileTreeRow,
  COMBINED_DIFF_TREE_ROW_HEIGHT_PX
} from './combined-diff-file-tree-row'
import type { CombinedDiffTreeNode } from './combined-diff-file-tree-model'
import type { CombinedDiffViewedMark } from './use-combined-diff-viewed-marks'

const getTreeRowKey = (node: CombinedDiffTreeNode): string => node.key

/** Window large reviews; keep small trees in natural flow to preserve their markup. */
export function CombinedDiffFileTreeRows({
  rows,
  mode,
  worktreePath,
  sourceWorkspaceId,
  activeSectionKey,
  sectionIndexByKey,
  collapsedDirectoryKeys,
  visibleFileCounts,
  viewedMarks,
  scrollElement,
  onToggleDirectory,
  onMarkViewed,
  onNavigate
}: {
  rows: readonly CombinedDiffTreeNode[]
  mode: CombinedDiffFileTreeMode
  worktreePath: string
  sourceWorkspaceId?: string
  activeSectionKey: string | null
  sectionIndexByKey: ReadonlyMap<string, number>
  collapsedDirectoryKeys: ReadonlySet<string>
  visibleFileCounts: ReadonlyMap<string, number> | undefined
  viewedMarks: ReadonlyMap<string, CombinedDiffViewedMark> | undefined
  scrollElement: HTMLDivElement | null
  onToggleDirectory: (key: string) => void
  onMarkViewed: (node: CombinedDiffTreeNode, viewed: boolean) => void
  onNavigate: (entry: CombinedDiffFileTreeEntry) => void
}): React.JSX.Element {
  return (
    <VirtualizedList
      rows={rows}
      scrollElement={scrollElement}
      estimateRowHeightPx={COMBINED_DIFF_TREE_ROW_HEIGHT_PX}
      fixedRowHeight
      getRowKey={getTreeRowKey}
      renderRow={(node) => (
        <CombinedDiffFileTreeRow
          key={node.key}
          node={node}
          mode={mode}
          worktreePath={worktreePath}
          sourceWorkspaceId={sourceWorkspaceId}
          activeSectionKey={activeSectionKey}
          sectionIndexByKey={sectionIndexByKey}
          isCollapsed={collapsedDirectoryKeys.has(node.key)}
          visibleFileCount={visibleFileCounts?.get(node.key)}
          viewed={viewedMarks?.get(node.key)?.checked}
          viewedPending={viewedMarks?.get(node.key)?.pending}
          onToggleDirectory={onToggleDirectory}
          onMarkViewed={onMarkViewed}
          onNavigate={onNavigate}
        />
      )}
    />
  )
}
