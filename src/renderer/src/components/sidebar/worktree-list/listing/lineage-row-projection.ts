import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { buildRenderRowKeyIndex, type RenderRow } from './render-row'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import { isPinnedWorktreeRow, workspaceRowIdentity } from './renderable-rows'
import { compactTreeSlots } from './compact-tree-slots'
import { TREE_ROW_GAP } from '../viewport/virtual-rows'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import {
  getFolderWorkspaceRowGeometry,
  getWorktreeCardContentIndentDirect,
  getWorktreeCardSurfaceInsetDirect,
  FLUSH_CARD_CONTENT_PULLBACK,
  NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK,
  FLUSH_CARD_MIN_CONTENT_INSET,
  NEW_CARD_MIN_CONTENT_INSET,
  WORKTREE_CARD_SURFACE_LEFT_INSET,
  LINEAGE_CHILDREN_INLINE_OFFSET,
  LEGACY_STATUS_LANE_CENTER
} from '../rows/indentation'

export type LineageRowFrame = {
  parent: number | null
  root: number
  end: number
  left: number
  right: number
  contentIndent: number
  before: number
  after: number
  closing: number
  guides: LineageRowGuides | null
}

/** One ancestor line passing through a row; rows share their parent's tail so building is O(1). */
export type LineageRail = { readonly x: number; readonly next: LineageRail | null }

/** Tree connector x-offsets (row-relative px) that tie a nested workspace to its parent. */
export type LineageRowGuides = {
  // Ancestors whose later children sit below this row, so their line passes straight through.
  rails: LineageRail | null
  // The elbow from the immediate parent's line into this row's card.
  branch: { x: number; to: number; last: boolean } | null
  // This row's own line down to its first visible child.
  stem: number | null
}

// Why: children inset LINEAGE_CHILDREN_INLINE_OFFSET from the parent's status lane, so the lane
// center sits this far left of the child surface (w-5 new-style lane vs size-4 legacy dot).
const NEW_STYLE_GUIDE_OFFSET = 8
const LEGACY_GUIDE_OFFSET = LINEAGE_CHILDREN_INLINE_OFFSET - LEGACY_STATUS_LANE_CENTER
// Why: ends the elbow on the child card's left border (ml-1 margin + 1px border).
const BRANCH_END_INSET = WORKTREE_CARD_SURFACE_LEFT_INSET
// Why: a compact line starts with its agent's logo, so its connector stands under the logo's middle.
const COMPACT_GUIDE_SHIFT = 5

export type LineageRowProjection = ReturnType<typeof buildLineageRowProjection>

/** Space above a nested row, and below every row. */
function rowGapsFor(style: {
  compactLine: boolean
  newCardStyle: boolean
  v2: boolean
  tree: boolean
}): { row: number; firstChild: number; child: number } {
  if (style.tree) {
    return { row: TREE_ROW_GAP, firstChild: TREE_ROW_GAP, child: TREE_ROW_GAP }
  }
  return {
    row: style.compactLine ? 0 : 6,
    // Why: v1 already carries pb-1.5 + border below its toggle; v2 starts the tree line below the card.
    firstChild: !style.newCardStyle ? 6 : style.v2 ? 4 : 0,
    child: 4
  }
}

export function buildLineageRowProjection(
  rows: readonly RenderRow[],
  groupBy: WorktreeGroupBy,
  newCardStyle: boolean,
  statusLane = newCardStyle,
  // Compact lines (as under a bot) stack in normal flow, spaced by their own list.
  // `v2`: Minimal (v2) cards, which have no leading status lane and wider inner padding.
  // `tree`: Compact tree, whose one-line rows hang off a line under their project's chevron.
  {
    compactLine = false,
    v2 = false,
    tree = false
  }: { compactLine?: boolean; v2?: boolean; tree?: boolean } = {}
) {
  const gaps = rowGapsFor({ compactLine, newCardStyle, v2, tree })
  const treeSlots = compactTreeSlots(rows, tree)
  const frames: LineageRowFrame[] = []
  const stack: number[] = []
  const isGrouped = groupBy !== 'none'
  let hasNestedLineage = false
  let hasCollapsedLineage = false
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    const treeSlot = treeSlots[index]
    const isWorkspace = row.type === 'item' || row.type === 'folder-workspace'
    while (stack.length > 0) {
      const top = stack.at(-1)!
      const parentRow = rows[top]
      if (
        isWorkspace &&
        (parentRow.type === 'item' || parentRow.type === 'folder-workspace') &&
        parentRow.depth < row.depth
      ) {
        break
      }
      stack.pop()
      frames[top].end = index - 1
    }
    const parent = isWorkspace ? (stack.at(-1) ?? null) : null
    let left = 0
    let right = 0
    let contentIndent = 0
    let before = 0
    if (isWorkspace) {
      if (row.lineageCollapsed === true) {
        hasCollapsedLineage = true
      }
      if (parent !== null) {
        hasNestedLineage = true
        const ancestor = frames[parent]
        const minPadding = v2 ? NEW_CARD_MIN_CONTENT_INSET : FLUSH_CARD_MIN_CONTENT_INSET
        const padding = Math.max(
          minPadding,
          ancestor.contentIndent -
            FLUSH_CARD_CONTENT_PULLBACK -
            (statusLane ? NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK : 0)
        )
        const childInlineOffset = v2 ? 10 : LINEAGE_CHILDREN_INLINE_OFFSET
        left = ancestor.left + WORKTREE_CARD_SURFACE_LEFT_INSET + padding + childInlineOffset
        right = ancestor.right
        before = parent === index - 1 ? gaps.firstChild : gaps.child
      } else if (row.type === 'folder-workspace') {
        const geometry = getFolderWorkspaceRowGeometry({
          experimentalNewWorktreeCardStyle: newCardStyle,
          isFolderBackedWorkspaceChild:
            !isPinnedWorktreeRow(row) &&
            groupBy === 'repo' &&
            row.projectGroup.createdFrom === 'folder-scan',
          isGrouped,
          groupDepth: row.groupDepth,
          lineageDepth: row.depth
        })
        left = geometry.surfaceInset
        contentIndent = Math.max(0, geometry.cardContentIndent)
      } else {
        const surfaceInset = getWorktreeCardSurfaceInsetDirect(isGrouped, row.groupDepth)
        left = surfaceInset
        contentIndent = Math.max(
          0,
          getWorktreeCardContentIndentDirect(isGrouped, row.groupDepth, row.depth) - surfaceInset
        )
        if (treeSlot) {
          left += treeSlot.inset
          contentIndent = 0
        }
      }
    }
    frames.push({
      parent,
      root: parent === null ? index : frames[parent].root,
      end: index,
      left,
      right,
      contentIndent,
      before,
      after: gaps.row,
      closing: 0,
      guides: treeSlot?.guides ?? null
    })
    if (isWorkspace) {
      stack.push(index)
    }
  }
  while (stack.length > 0) {
    frames[stack.pop()!].end = rows.length - 1
  }
  if (hasNestedLineage) {
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index]
      if (frame.end > index && !compactLine) {
        frames[frame.end].closing += 7
      }
      const next = frames[index + 1]
      frame.after = next?.root === frame.root ? 0 : gaps.row
    }
    const guideOffset = statusLane || v2 ? NEW_STYLE_GUIDE_OFFSET : LEGACY_GUIDE_OFFSET
    const guideShift = compactLine ? COMPACT_GUIDE_SHIFT : 0
    const guideX = (index: number) => frames[index].left - guideOffset + guideShift
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index]
      const hasChildren = frame.end > index && frames[index + 1]?.parent === index
      if (frame.parent === null && !hasChildren) {
        continue
      }
      let rails: LineageRail | null = frame.guides?.rails ?? null
      let branch: LineageRowGuides['branch'] = frame.guides?.branch ?? null
      const parent = frame.parent
      if (parent !== null) {
        branch = {
          x: guideX(index),
          to: frame.left + BRANCH_END_INSET,
          last: frame.end === frames[parent].end
        }
        // Why: this runs for every row before virtualization, so extend the parent's shared rail list
        // in O(1) instead of walking or copying ancestors; only visible rows walk it to paint.
        const parentRails = frames[parent].guides!.rails
        const grandparent = frames[parent].parent
        rails =
          grandparent !== null && frames[parent].end < frames[grandparent].end
            ? { x: guideX(parent), next: parentRails }
            : parentRails
      }
      frame.guides = {
        rails,
        branch,
        // Why: v2 has no leading status lane, so a parent stem would slice through line 2 text.
        stem: hasChildren && !v2 ? guideX(index + 1) : null
      }
    }
  }
  let cachedOccurrencesByIdentity: Map<string, number[]> | null = null
  let rowKeys: ReturnType<typeof buildRenderRowKeyIndex> | null = null
  const hasAnyLineageFamily = hasNestedLineage || hasCollapsedLineage
  return {
    frames,
    hasAnyLineageFamily,
    tree,
    get occurrencesByIdentity(): Map<string, number[]> {
      if (!cachedOccurrencesByIdentity) {
        cachedOccurrencesByIdentity = buildOccurrencesByIdentity(rows)
      }
      return cachedOccurrencesByIdentity
    },
    // Why: only the virtual list reads these; other callers skip hashing every row key.
    get rowIndexByKey(): Map<string, number> {
      return (rowKeys ??= buildRenderRowKeyIndex(rows)).rowIndexByKey
    },
    get restoreSignal(): string {
      return (rowKeys ??= buildRenderRowKeyIndex(rows)).restoreSignal
    }
  }
}

function buildOccurrencesByIdentity(rows: readonly RenderRow[]): Map<string, number[]> {
  const occurrencesByIdentity = new Map<string, number[]>()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row.type !== 'item' && row.type !== 'folder-workspace') {
      continue
    }
    const identity = workspaceRowIdentity(row)
    const occurrences = occurrencesByIdentity.get(identity)
    if (occurrences) {
      occurrences.push(index)
    } else {
      occurrencesByIdentity.set(identity, [index])
    }
  }
  return occurrencesByIdentity
}

const EMPTY_SUBTREE_RANGES: readonly { start: number; end: number }[] = []
export const EMPTY_ACTIVE_FAMILY_ROOTS: ReadonlySet<number> = new Set()

export function useDraggedSubtreeRanges(
  projection: LineageRowProjection,
  identity: string | null
): readonly { start: number; end: number }[] {
  return useMemo(() => {
    const occurrences = identity ? projection.occurrencesByIdentity.get(identity) : undefined
    return occurrences?.length
      ? occurrences.map((start) => ({ start, end: projection.frames[start].end }))
      : EMPTY_SUBTREE_RANGES
  }, [projection, identity])
}

function hasHiddenLineageChildren(row: RenderRow): boolean {
  return (row.type === 'item' || row.type === 'folder-workspace') && row.lineageCollapsed === true
}

export function getActiveFamilyRoots(
  rows: readonly RenderRow[],
  projection: LineageRowProjection,
  activeWorktreeId: string | null,
  activeWorkspaceExecutionHostId: ExecutionHostId | null
): ReadonlySet<number> {
  if (!activeWorktreeId || !projection.hasAnyLineageFamily) {
    return EMPTY_ACTIVE_FAMILY_ROOTS
  }
  const roots = new Set<number>()
  const addRoots = (occurrences: readonly number[]) => {
    for (const index of occurrences) {
      const root = projection.frames[index].root
      // A collapsed family paints its root too: the band keeps the card's own background from
      // handing back and forth when the children are shown or hidden.
      if (projection.frames[root].end > root || hasHiddenLineageChildren(rows[root])) {
        roots.add(root)
      }
    }
  }
  if (activeWorkspaceExecutionHostId) {
    addRoots(
      projection.occurrencesByIdentity.get(
        composeWorktreeHostIdentity(activeWorkspaceExecutionHostId, activeWorktreeId)
      ) ?? []
    )
  } else {
    for (const [identity, occurrences] of projection.occurrencesByIdentity) {
      if (getWorktreeIdFromHostIdentity(identity) === activeWorktreeId) {
        addRoots(occurrences)
      }
    }
  }
  return roots
}

export function useLineageRowProjection({
  rows,
  groupBy,
  newCardStyle,
  newCardStyleV2 = false,
  tree = false,
  activeWorktreeId,
  activeWorkspaceExecutionHostId
}: {
  rows: RenderRow[]
  groupBy: WorktreeGroupBy
  newCardStyle: boolean
  newCardStyleV2?: boolean
  tree?: boolean
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}) {
  const statusLane = useAppStoreKey('worktreeCardProperties', (worktreeCardProperties) =>
    newCardStyle && !newCardStyleV2 ? worktreeCardProperties.includes('status') : false
  )
  const projection = useMemo(
    () =>
      buildLineageRowProjection(rows, groupBy, newCardStyle, statusLane, {
        v2: newCardStyleV2,
        tree
      }),
    [rows, groupBy, newCardStyle, statusLane, newCardStyleV2, tree]
  )
  const firstHeaderIndex = useMemo(
    () => rows.findIndex((row) => row.type === 'header' || row.type === 'host-header'),
    [rows]
  )
  const activeFamilyRoots = useMemo(
    () => getActiveFamilyRoots(rows, projection, activeWorktreeId, activeWorkspaceExecutionHostId),
    [activeWorktreeId, activeWorkspaceExecutionHostId, projection, rows]
  )
  return { projection, activeFamilyRoots, firstHeaderIndex }
}
