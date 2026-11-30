import { createStringListFingerprinter } from '../../../../../../shared/text/string-fingerprint'
import { getRenderRowKey, type RenderRow } from './render-row'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type {
  GroupHeaderRow,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import {
  getFolderWorkspaceRowGeometry,
  getProjectGroupHeaderPaddingLeft,
  getWorktreeCardContentIndentDirect,
  getWorktreeCardSurfaceInsetDirect,
  FLUSH_CARD_CONTENT_PULLBACK,
  NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK,
  FLUSH_CARD_MIN_CONTENT_INSET,
  WORKTREE_CARD_SURFACE_MARGIN,
  LINEAGE_CHILDREN_INLINE_OFFSET,
  SECTION_HEADER_ICON_CENTER_OFFSET,
  SECTION_CHILD_SURFACE_GAP,
  HOST_SECTION_HEADER_GUIDE_X,
  WORKTREE_SECTION_HEADER_PADDING_LEFT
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
  // Root workspace rows under a section header: the header's rail x, and whether the row ends the section.
  sectionGuideX: number | null
  sectionLastChild: boolean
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
const LEGACY_GUIDE_OFFSET = 10
// Why: ends the elbow on the child card's left border (ml-1 margin + 1px border).
const BRANCH_END_INSET = WORKTREE_CARD_SURFACE_MARGIN + 1

// Why: matches SectionHeader's own padding so the rail drops from its icon's center.
function getSectionHeaderGuideX(row: GroupHeaderRow, groupBy: WorktreeGroupBy): number {
  const paddingLeft =
    groupBy === 'repo' && (row.repo !== undefined || row.projectGroup !== undefined)
      ? getProjectGroupHeaderPaddingLeft(row.projectGroupDepth ?? 0)
      : WORKTREE_SECTION_HEADER_PADDING_LEFT
  return paddingLeft + SECTION_HEADER_ICON_CENTER_OFFSET
}

export type LineageRowProjection = ReturnType<typeof buildLineageRowProjection>

export function buildLineageRowProjection(
  rows: readonly RenderRow[],
  groupBy: WorktreeGroupBy,
  newCardStyle: boolean,
  statusLane = newCardStyle
) {
  const rowIndexByKey = new Map<string, number>()
  const restoreFingerprinter = createStringListFingerprinter()
  const frames: LineageRowFrame[] = []
  const stack: number[] = []
  const isGrouped = groupBy !== 'none'
  let hasNestedLineage = false
  let hasCollapsedLineage = false
  // Workspace roots after a section header nest under it as tree children.
  let hasSectionChildren = false
  let section: { guideX: number; lastRoot: number | null } | null = null
  const closeSection = (): void => {
    if (section?.lastRoot != null) {
      frames[section.lastRoot].sectionLastChild = true
    }
    section = null
  }
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    const key = getRenderRowKey(row)
    restoreFingerprinter.push(key)
    rowIndexByKey.set(key, index)
    const isWorkspace = row.type === 'item' || row.type === 'folder-workspace'
    if (row.type === 'header' || row.type === 'host-header') {
      closeSection()
      section = {
        guideX:
          row.type === 'header'
            ? getSectionHeaderGuideX(row, groupBy)
            : HOST_SECTION_HEADER_GUIDE_X,
        lastRoot: null
      }
    }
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
    let sectionGuideX: number | null = null
    if (isWorkspace) {
      if (row.lineageCollapsed === true) {
        hasCollapsedLineage = true
      }
      if (parent !== null) {
        hasNestedLineage = true
        const ancestor = frames[parent]
        const padding = Math.max(
          FLUSH_CARD_MIN_CONTENT_INSET,
          ancestor.contentIndent -
            FLUSH_CARD_CONTENT_PULLBACK -
            (statusLane ? NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK : 0)
        )
        left =
          ancestor.left +
          WORKTREE_CARD_SURFACE_MARGIN +
          1 +
          padding +
          LINEAGE_CHILDREN_INLINE_OFFSET
        right = ancestor.right + 7
        // Why: the parent card already carries pb-1.5 + 1px border below the children toggle; avoid double-counting.
        before = parent === index - 1 ? (newCardStyle ? 0 : 6) : 4
      } else {
        if (row.type === 'folder-workspace') {
          const geometry = getFolderWorkspaceRowGeometry({
            experimentalNewWorktreeCardStyle: newCardStyle,
            isFolderBackedWorkspaceChild:
              groupBy === 'repo' && row.projectGroup.createdFrom === 'folder-scan',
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
        }
        if (section !== null) {
          hasSectionChildren = true
          left = section.guideX + SECTION_CHILD_SURFACE_GAP
          sectionGuideX = section.guideX
          section.lastRoot = index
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
      after: 6,
      closing: 0,
      guides: null,
      sectionGuideX,
      sectionLastChild: false
    })
    if (isWorkspace) {
      stack.push(index)
    }
  }
  while (stack.length > 0) {
    frames[stack.pop()!].end = rows.length - 1
  }
  closeSection()
  if (hasNestedLineage || hasSectionChildren) {
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index]
      if (frame.end > index) {
        frames[frame.end].closing += 7
      }
      const next = frames[index + 1]
      frame.after = next?.root === frame.root ? 0 : 6
    }
    const guideOffset = statusLane ? NEW_STYLE_GUIDE_OFFSET : LEGACY_GUIDE_OFFSET
    const guideX = (index: number) => frames[index].left - guideOffset
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index]
      const hasChildren = frame.end > index && frames[index + 1]?.parent === index
      const sectionX = frame.sectionGuideX
      if (frame.parent === null && !hasChildren && sectionX === null) {
        continue
      }
      let rails: LineageRail | null = null
      let branch: LineageRowGuides['branch'] = null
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
        // The section rail keeps passing through a section child's subtree until the section ends.
        const parentSectionX = frames[parent].sectionGuideX
        if (parentSectionX !== null && !frames[parent].sectionLastChild) {
          rails = { x: parentSectionX, next: rails }
        }
      } else if (sectionX !== null) {
        branch = {
          x: sectionX,
          to: frame.left + BRANCH_END_INSET,
          last: frame.sectionLastChild
        }
      }
      frame.guides = {
        rails,
        branch,
        stem: hasChildren ? guideX(index + 1) : null
      }
    }
  }
  let cachedOccurrencesByIdentity: Map<string, number[]> | null = null
  const hasAnyLineageFamily = hasNestedLineage || hasCollapsedLineage
  return {
    frames,
    hasAnyLineageFamily,
    get occurrencesByIdentity(): Map<string, number[]> {
      if (!cachedOccurrencesByIdentity) {
        cachedOccurrencesByIdentity = buildOccurrencesByIdentity(rows)
      }
      return cachedOccurrencesByIdentity
    },
    rowIndexByKey,
    restoreSignal: restoreFingerprinter.digest()
  }
}

function buildOccurrencesByIdentity(rows: readonly RenderRow[]): Map<string, number[]> {
  const occurrencesByIdentity = new Map<string, number[]>()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row.type !== 'item' && row.type !== 'folder-workspace') {
      continue
    }
    const identity =
      row.type === 'item'
        ? getWorktreeHostIdentity(row.worktree)
        : getFolderWorkspaceHostIdentity(row.folderWorkspace)
    const occurrences = occurrencesByIdentity.get(identity)
    if (occurrences) {
      occurrences.push(index)
    } else {
      occurrencesByIdentity.set(identity, [index])
    }
  }
  return occurrencesByIdentity
}
