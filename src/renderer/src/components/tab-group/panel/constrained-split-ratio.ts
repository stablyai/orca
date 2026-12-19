import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

const constrainedRows = new WeakMap<object, HTMLElement>()

export function registerConstrainedRow(node: TabGroupLayoutNode, row: HTMLElement | null): void {
  if (row) {
    constrainedRows.set(node, row)
  } else {
    constrainedRows.delete(node)
  }
}

// The top-right strip's minimum width can move the divider away from its saved ratio.
export function constrainedSplitRatio(node: object): number | undefined {
  const row = constrainedRows.get(node)
  const first = row?.firstElementChild?.clientWidth
  const second = row?.lastElementChild?.clientWidth
  return first && second ? first / (first + second) : undefined
}
