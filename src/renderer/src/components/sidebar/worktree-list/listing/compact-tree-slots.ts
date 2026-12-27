import {
  getTreeProjectRailLeft,
  TREE_MERGED_PROJECT_INSET,
  TREE_RAIL_END_WIDTH,
  TREE_WORKTREE_INSET
} from '../rows/indentation'
import type { LineageRowGuides } from './lineage-row-projection'
import type { RenderRow } from './render-row'

export type CompactTreeSlot = {
  /** Added to the row's usual left edge. */
  inset: number
  guides: LineageRowGuides | null
}

/**
 * Compact tree: where each worktree sits beside its project's line. The line turns into the project's
 * last top-level worktree, so the rows below read as outside it.
 */
export function compactTreeSlots(
  rows: readonly RenderRow[],
  tree: boolean
): (CompactTreeSlot | undefined)[] {
  const slots: (CompactTreeSlot | undefined)[] = []
  if (!tree) {
    return slots
  }
  let railX: number | null = null
  for (const row of rows) {
    if (row.type === 'header' || row.type === 'host-header') {
      railX =
        row.type === 'header' && row.treeRow === 'group'
          ? getTreeProjectRailLeft(row.projectGroupDepth ?? 0)
          : null
    }
    if (row.type !== 'item') {
      slots.push(undefined)
    } else if (row.mergedProject) {
      slots.push({ inset: TREE_MERGED_PROJECT_INSET, guides: null })
    } else if (railX === null) {
      slots.push(undefined)
    } else {
      slots.push({
        inset: TREE_WORKTREE_INSET,
        guides: { rails: { x: railX, next: null }, branch: null, stem: null }
      })
    }
  }
  endRails(rows, slots)
  return slots
}

function endRails(rows: readonly RenderRow[], slots: (CompactTreeSlot | undefined)[]): void {
  let ended = false
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    const slot = slots[index]
    if (row.type === 'header' || row.type === 'host-header') {
      ended = false
    } else if (row.type === 'item' && slot?.guides?.rails && !ended) {
      const { x } = slot.guides.rails
      ended = row.depth === 0
      slot.guides = ended
        ? { rails: null, branch: { x, to: x + TREE_RAIL_END_WIDTH, last: true }, stem: null }
        : null
    }
  }
}
