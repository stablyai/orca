import { useCallback, useMemo } from 'react'
import { collectSourceControlTreeFileEntries } from '../../../../../../shared/source-control/listing/source-control-tree'
import {
  getCombinedDiffFileTreeSectionKey,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'
import type { CombinedDiffTreeNode } from './combined-diff-file-tree-model'

export type CombinedDiffViewedCheckboxes = {
  /** Files whose mark is still being saved. */
  pendingPaths: ReadonlySet<string>
  onChange: (paths: readonly string[], viewed: boolean) => void
}
export type CombinedDiffViewedMark = { checked: boolean | 'indeterminate'; pending: boolean }

/** Marks every shown row in one pass: `rows` is the flattened tree, and its top rows hold the rest. */
export function getCombinedDiffViewedMarks({
  rows,
  mode,
  viewedSectionKeys,
  pendingPaths
}: {
  rows: readonly CombinedDiffTreeNode[]
  mode: CombinedDiffFileTreeMode
  viewedSectionKeys: ReadonlySet<string>
  pendingPaths: ReadonlySet<string>
}): ReadonlyMap<string, CombinedDiffViewedMark> {
  const marks = new Map<string, CombinedDiffViewedMark>()
  const visit = (node: CombinedDiffTreeNode): CombinedDiffViewedMark => {
    let mark: CombinedDiffViewedMark
    if (node.type === 'file') {
      mark = {
        checked: viewedSectionKeys.has(getCombinedDiffFileTreeSectionKey(mode, node.entry)),
        pending: pendingPaths.has(node.entry.path)
      }
    } else {
      const [first, ...others] = node.children.map(visit)
      mark = {
        checked: others.every(({ checked }) => checked === first.checked)
          ? first.checked
          : 'indeterminate',
        pending: first.pending || others.some(({ pending }) => pending)
      }
    }
    marks.set(node.key, mark)
    return mark
  }
  for (const row of rows) {
    if (row.depth === 0) {
      visit(row)
    }
  }
  return marks
}

/** Without `checkboxes` nothing is worked out. */
export function useCombinedDiffViewedMarks({
  rows,
  mode,
  viewedSectionKeys,
  checkboxes
}: {
  rows: readonly CombinedDiffTreeNode[]
  mode: CombinedDiffFileTreeMode
  viewedSectionKeys: ReadonlySet<string>
  checkboxes: CombinedDiffViewedCheckboxes | undefined
}): {
  viewedMarks: ReadonlyMap<string, CombinedDiffViewedMark> | undefined
  markViewed: (node: CombinedDiffTreeNode, viewed: boolean) => void
} {
  const pendingPaths = checkboxes?.pendingPaths
  const onChange = checkboxes?.onChange
  const viewedMarks = useMemo(
    () =>
      pendingPaths && getCombinedDiffViewedMarks({ rows, mode, viewedSectionKeys, pendingPaths }),
    [mode, pendingPaths, rows, viewedSectionKeys]
  )
  const markViewed = useCallback(
    (node: CombinedDiffTreeNode, viewed: boolean) => {
      const paths = collectSourceControlTreeFileEntries(node)
        .filter(
          (entry) =>
            viewedSectionKeys.has(getCombinedDiffFileTreeSectionKey(mode, entry)) !== viewed
        )
        .map((entry) => entry.path)
      onChange?.(paths, viewed)
    },
    [mode, onChange, viewedSectionKeys]
  )
  return { viewedMarks, markViewed }
}
