export const SIDEBAR_TREE_INDENT = 18
// Why: keeps project-grouped cards reading as children after the surface inset is subtracted.
const PROJECT_WORKTREE_CARD_EXTRA_INDENT = 2
// Why: seats full-row flush-card content under the group header; smaller pullback = more indent.
export const FLUSH_CARD_CONTENT_PULLBACK = 4
// Why: the new card's status lane is 8px wider than the legacy one; pulling back keeps titles aligned.
export const NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK = 8
// Why: keeps a zero-indent flush card off the sidebar edge.
export const FLUSH_CARD_MIN_CONTENT_INSET = 2
// Why: lane-less new cards have no leading status column, so text needs symmetric inner padding.
export const NEW_CARD_MIN_CONTENT_INSET = 10
export const WORKTREE_CARD_SURFACE_MARGIN = 4
export const WORKTREE_CARD_SURFACE_LEFT_INSET = WORKTREE_CARD_SURFACE_MARGIN + 1
// Why: level-1 lineage keeps the grouped-card anchor; deeper levels advance evenly, not cumulatively.
export const LINEAGE_IMMEDIATE_PARENT_STEP =
  SIDEBAR_TREE_INDENT + PROJECT_WORKTREE_CARD_EXTRA_INDENT
export const LINEAGE_NESTED_ROW_SURFACE_INSET = 0
export const LINEAGE_CHILDREN_INLINE_OFFSET =
  LINEAGE_IMMEDIATE_PARENT_STEP - FLUSH_CARD_MIN_CONTENT_INSET
export const LEGACY_STATUS_LANE_CENTER = 8

// Why: header icon+gap (22) vs. card margin+border+legacy lane+gap (23) minus pullback lands the title on the header label.
const GROUPED_CARD_TITLE_HEADER_LABEL_OFFSET = 3
export const PROJECT_GROUP_HEADER_BASE_PADDING = 10
// Why: shared with project headers so titles don't shift when grouping mode changes.
export const WORKTREE_SECTION_HEADER_PADDING_LEFT = PROJECT_GROUP_HEADER_BASE_PADDING
// Why: Pinned has no leading icon, so its label must line up with the "Projects" section title
// (px-2 + pl-2 = 16px) after the viewport's 4px pl-1 gutter.
export const PINNED_SECTION_HEADER_PADDING_LEFT = 12
export const PROJECT_GROUP_HEADER_INDENT = 10
export const MAX_PROJECT_GROUP_HEADER_DEPTH = 6

// Frame insets use viewport pixels; the status lane inside its parent card scales.
export function getLineageGuideX(
  parentLeft: number,
  childLeft: number,
  wideLane: boolean,
  rowScale: number
): number {
  const laneCenter = wideLane ? 10 : LEGACY_STATUS_LANE_CENTER
  const laneInset = childLeft - parentLeft - LINEAGE_CHILDREN_INLINE_OFFSET + laneCenter
  return parentLeft + laneInset * rowScale
}

export function getLineageTickInset(compactLine: boolean): number {
  // Compact lines extend to their own status glyph. Other ticks end at the card border.
  return (
    WORKTREE_CARD_SURFACE_LEFT_INSET +
    (compactLine ? FLUSH_CARD_MIN_CONTENT_INSET + LEGACY_STATUS_LANE_CENTER : 0)
  )
}

function clampDepth(depth: number): number {
  return Math.max(0, Math.floor(Number.isFinite(depth) ? depth : 0))
}

export function getProjectGroupHeaderPaddingLeft(depth: number): number {
  return (
    PROJECT_GROUP_HEADER_BASE_PADDING +
    Math.min(clampDepth(depth), MAX_PROJECT_GROUP_HEADER_DEPTH) * PROJECT_GROUP_HEADER_INDENT
  )
}

export function getWorktreeCardContentIndentDirect(
  isGrouped: boolean,
  groupDepth: number,
  lineageDepth: number
): number {
  const lineageIndent = clampDepth(lineageDepth) * SIDEBAR_TREE_INDENT
  return isGrouped
    ? getProjectGroupHeaderPaddingLeft(groupDepth) +
        GROUPED_CARD_TITLE_HEADER_LABEL_OFFSET +
        lineageIndent
    : lineageIndent
}

export function getWorktreeCardContentIndent(args: {
  isGrouped: boolean
  groupDepth: number
  lineageDepth: number
}): number {
  return getWorktreeCardContentIndentDirect(args.isGrouped, args.groupDepth, args.lineageDepth)
}

export function getFolderWorkspaceCardContentIndent(args: { groupDepth: number }): number {
  const parentGroupDepth = Math.max(0, clampDepth(args.groupDepth) - 1)
  // Why: folder workspaces are direct children of their folder group, so they align to its label.
  return getProjectGroupHeaderPaddingLeft(parentGroupDepth) + GROUPED_CARD_TITLE_HEADER_LABEL_OFFSET
}

export function getFolderWorkspaceCardSurfaceInset(args: {
  isGrouped: boolean
  groupDepth: number
}): number {
  const contentAnchor = getFolderWorkspaceCardContentIndent({ groupDepth: args.groupDepth })
  const genericSurfaceInset = getWorktreeCardSurfaceInset(args)
  const maxSurfaceInset =
    contentAnchor - WORKTREE_CARD_SURFACE_MARGIN - FLUSH_CARD_MIN_CONTENT_INSET

  // Why: caps deep surfaces so flush-card margin plus minimum padding keep the anchor compact.
  return Math.min(genericSurfaceInset, Math.max(0, maxSurfaceInset))
}

export function getFolderWorkspaceRowGeometry(args: {
  experimentalNewWorktreeCardStyle: boolean
  isFolderBackedWorkspaceChild: boolean
  isGrouped: boolean
  groupDepth: number
  lineageDepth: number
}): {
  surfaceInset: number
  cardContentIndent: number
} {
  if (args.experimentalNewWorktreeCardStyle && args.isFolderBackedWorkspaceChild) {
    // Why: standalone rows get no lineage wrapper offset, so align to the grouped repo-card anchor.
    const parentGroupDepth = Math.max(0, clampDepth(args.groupDepth) - 1)
    const contentAnchor = getWorktreeCardContentIndent({
      isGrouped: true,
      groupDepth: parentGroupDepth,
      lineageDepth: 0
    })
    const surfaceInset = getWorktreeCardSurfaceInset({
      isGrouped: true,
      groupDepth: parentGroupDepth
    })

    return {
      surfaceInset,
      cardContentIndent: Math.max(0, contentAnchor - surfaceInset)
    }
  }

  const contentIndent = args.isFolderBackedWorkspaceChild
    ? getFolderWorkspaceCardContentIndent({
        groupDepth: args.groupDepth
      })
    : getWorktreeCardContentIndent({
        isGrouped: args.isGrouped,
        groupDepth: args.groupDepth,
        lineageDepth: args.lineageDepth
      })
  // Why: legacy folder-scanned workspaces keep the compact anchor; other rows use the normal path.
  const surfaceInset = args.isFolderBackedWorkspaceChild
    ? getFolderWorkspaceCardSurfaceInset({
        isGrouped: true,
        groupDepth: args.groupDepth
      })
    : getWorktreeCardSurfaceInset({
        isGrouped: args.isGrouped,
        groupDepth: args.groupDepth
      })

  return {
    surfaceInset,
    cardContentIndent: Math.max(0, contentIndent - surfaceInset)
  }
}

export function getWorktreeCardSurfaceInsetDirect(isGrouped: boolean, groupDepth: number): number {
  // Why: steps with group headers so each card edge keeps the same offset from its header icon.
  return isGrouped
    ? getProjectGroupHeaderPaddingLeft(groupDepth) - PROJECT_GROUP_HEADER_BASE_PADDING
    : 0
}

export function getWorktreeCardSurfaceInset(args: {
  isGrouped: boolean
  groupDepth: number
}): number {
  return getWorktreeCardSurfaceInsetDirect(args.isGrouped, args.groupDepth)
}

export function getFlushWorktreeCardPaddingLeft(
  contentIndent: number,
  applyNewCardStyleStatusLaneOffset = false,
  minInset = FLUSH_CARD_MIN_CONTENT_INSET
): string {
  const pullback =
    FLUSH_CARD_CONTENT_PULLBACK +
    (applyNewCardStyleStatusLaneOffset ? NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK : 0)
  return contentIndent > 0
    ? `max(${minInset}px, calc(${contentIndent}px - ${pullback}px))`
    : `${minInset}px`
}

export function getNewCardStyleParentContentMarginLeft(contentIndent: number): number {
  if (contentIndent <= 0) {
    return 0
  }

  const legacyInnerPadding = Math.max(
    FLUSH_CARD_MIN_CONTENT_INSET,
    contentIndent - FLUSH_CARD_CONTENT_PULLBACK
  )
  const newInnerPadding = Math.max(
    FLUSH_CARD_MIN_CONTENT_INSET,
    contentIndent - FLUSH_CARD_CONTENT_PULLBACK - NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK
  )
  const paddingShift = legacyInnerPadding - newInnerPadding
  const remainingShift = NEW_CARD_STYLE_STATUS_LANE_EXTRA_PULLBACK - paddingShift
  if (remainingShift <= 0) {
    return 0
  }

  // Why: shallow rows hit the padding floor; finish with margin but never pass the inner edge.
  const rawMargin = -remainingShift
  return Math.max(-newInnerPadding, rawMargin)
}

export function getLineageChildrenInlineStyle(offset: number | string): {
  marginLeft: string
  width: string
} {
  const inlineOffset = typeof offset === 'number' ? `${offset}px` : offset
  return {
    marginLeft: inlineOffset,
    width: `calc(100% - ${inlineOffset})`
  }
}
