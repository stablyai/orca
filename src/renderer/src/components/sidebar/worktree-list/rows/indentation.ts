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
// Why: shared with Settings project nav, which renders without vertical indent guides.
export const PROJECT_GROUP_HEADER_INDENT = 10
// Why: a full tree step leaves room for the parent level's indent guide left of each sidebar card edge.
export const SIDEBAR_PROJECT_GROUP_HEADER_INDENT = SIDEBAR_TREE_INDENT
export const MAX_PROJECT_GROUP_HEADER_DEPTH = 6
// Matches the header icon slot (`size-4`) so a level's guide drops from the center of its icon.
const PROJECT_GROUP_HEADER_ICON_SIZE = 16

function clampDepth(depth: number): number {
  return Math.max(0, Math.floor(Number.isFinite(depth) ? depth : 0))
}

function getCardHeaderPaddingLeft(depth: number): number {
  // Why: allow cards one step past the header depth cap so max-depth guides never cross a card.
  return (
    PROJECT_GROUP_HEADER_BASE_PADDING +
    Math.min(clampDepth(depth), MAX_PROJECT_GROUP_HEADER_DEPTH + 1) *
      SIDEBAR_PROJECT_GROUP_HEADER_INDENT
  )
}

/** Left padding for a project or project-group header at `depth`. */
export function getProjectGroupHeaderPaddingLeft(depth: number): number {
  return (
    PROJECT_GROUP_HEADER_BASE_PADDING +
    Math.min(clampDepth(depth), MAX_PROJECT_GROUP_HEADER_DEPTH) *
      SIDEBAR_PROJECT_GROUP_HEADER_INDENT
  )
}

/** X-offset of the 1px vertical indent guide centered under a header icon at `level`. */
export function getIndentGuideOffset(level: number): number {
  return getProjectGroupHeaderPaddingLeft(level) + PROJECT_GROUP_HEADER_ICON_SIZE / 2
}

/** Rows in a project tree sit one level below their header, so their surface clears its guide. */
export function getProjectTreeCardDepth(isProjectTree: boolean, groupDepth: number): number {
  const depth = clampDepth(groupDepth)
  return isProjectTree ? depth + 1 : depth
}

/** Content indent for a workspace card before subtracting its surface inset. */
export function getWorktreeCardContentIndentDirect(
  isGrouped: boolean,
  groupDepth: number,
  lineageDepth: number
): number {
  const lineageIndent = clampDepth(lineageDepth) * SIDEBAR_TREE_INDENT
  return isGrouped
    ? getCardHeaderPaddingLeft(groupDepth) + GROUPED_CARD_TITLE_HEADER_LABEL_OFFSET + lineageIndent
    : lineageIndent
}

export function getWorktreeCardContentIndent(args: {
  isGrouped: boolean
  groupDepth: number
  lineageDepth: number
}): number {
  return getWorktreeCardContentIndentDirect(args.isGrouped, args.groupDepth, args.lineageDepth)
}

/** Outer left inset for a workspace card surface so it steps cleanly with its owning header. */
export function getWorktreeCardSurfaceInsetDirect(isGrouped: boolean, groupDepth: number): number {
  // Why: steps with group headers so each card edge keeps the same offset from its header icon.
  return isGrouped ? getCardHeaderPaddingLeft(groupDepth) - PROJECT_GROUP_HEADER_BASE_PADDING : 0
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
