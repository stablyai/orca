import {
  normalizeSelectionRange,
  type TerminalSelectionComment,
  type TerminalSelectionRange
} from './terminal-selection-comment-model'

/** Max composer footprint: 120px textarea cap + 78px header/footer/padding/border. */
export const TERMINAL_SELECTION_COMPOSER_MAX_SIZE = { width: 288, height: 198 } as const

export type CommentAnchorResolution = { status: 'anchored'; line: number } | { status: 'expired' }

export type RectBox = {
  left: number
  top: number
  width: number
  height: number
}

type ComposerPositionArgs = {
  selectionRange: TerminalSelectionRange
  viewportY: number
  cols: number
  rows: number
  screenRect: RectBox
  containerSize: { width: number; height: number }
  popoverSize: { width: number; height: number }
  topInset?: number
  margin?: number
  gap?: number
}

type ComposerPlacement = 'right' | 'left' | 'below' | 'above'

export type ComposerPosition = {
  left: number
  top: number
  placement: ComposerPlacement
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min
  }
  return Math.min(Math.max(value, min), max)
}

/** Places the comment composer beside the selection when room permits, clamped inside the pane bounds. */
export function computeComposerPosition(args: ComposerPositionArgs): ComposerPosition {
  const margin = args.margin ?? 8
  const gap = args.gap ?? 8
  const topInset = args.topInset ?? 0
  const minLeft = margin
  const maxLeft = Math.max(minLeft, args.containerSize.width - args.popoverSize.width - margin)
  const minTop = topInset + margin
  const maxTop = Math.max(minTop, args.containerSize.height - args.popoverSize.height - margin)

  const cols = Math.max(1, args.cols)
  const rows = Math.max(1, args.rows)
  const cellWidth = args.screenRect.width / cols
  const cellHeight = args.screenRect.height / rows
  const range = normalizeSelectionRange(args.selectionRange)

  const startRow = clamp(range.start.y - args.viewportY, 0, rows - 1)
  const endRow = clamp(range.end.y - args.viewportY, 0, rows - 1)
  const selectionLeft = args.screenRect.left + clamp(range.start.x, 0, cols) * cellWidth
  const selectionRight = args.screenRect.left + clamp(range.end.x + 1, 0, cols) * cellWidth
  const anchorRow = range.start.y === range.end.y ? startRow : endRow
  const anchorTop = args.screenRect.top + anchorRow * cellHeight
  const selectionBottom = args.screenRect.top + (endRow + 1) * cellHeight
  const selectionTop = args.screenRect.top + startRow * cellHeight

  const rightCandidate = selectionRight + gap
  if (rightCandidate + args.popoverSize.width <= args.containerSize.width - margin) {
    return {
      left: clamp(rightCandidate, minLeft, maxLeft),
      top: clamp(anchorTop, minTop, maxTop),
      placement: 'right'
    }
  }

  const leftCandidate = selectionLeft - args.popoverSize.width - gap
  if (leftCandidate >= minLeft) {
    return {
      left: clamp(leftCandidate, minLeft, maxLeft),
      top: clamp(anchorTop, minTop, maxTop),
      placement: 'left'
    }
  }

  const belowCandidate = selectionBottom + gap
  if (belowCandidate + args.popoverSize.height <= args.containerSize.height - margin) {
    return {
      left: clamp(selectionLeft, minLeft, maxLeft),
      top: clamp(belowCandidate, minTop, maxTop),
      placement: 'below'
    }
  }

  const aboveCandidate = selectionTop - args.popoverSize.height - gap
  return {
    left: clamp(selectionLeft, minLeft, maxLeft),
    top: clamp(aboveCandidate, minTop, maxTop),
    placement: aboveCandidate >= minTop ? 'above' : 'below'
  }
}

export type VisibleCommentMarker = {
  comment: TerminalSelectionComment
  top: number
  height: number
  startRow: number
  endRow: number
}

export function computeVisibleCommentMarkers(args: {
  comments: readonly TerminalSelectionComment[]
  viewportY: number
  rows: number
  screenRect: RectBox
  resolvedAnchors?: ReadonlyMap<string, CommentAnchorResolution>
}): VisibleCommentMarker[] {
  const { comments, viewportY, rows, screenRect, resolvedAnchors } = args
  if (comments.length === 0 || rows <= 0 || screenRect.height <= 0) {
    return []
  }
  const rowHeight = screenRect.height / rows
  const viewportEnd = viewportY + rows - 1
  const markers: VisibleCommentMarker[] = []

  for (const comment of comments) {
    const anchor = resolvedAnchors?.get(comment.id)
    // Suppress inline indicators once scrollback trims away the marked line; keep the comment in the tray.
    if (anchor?.status === 'expired') {
      continue
    }
    const lineDelta = anchor ? anchor.line - comment.startLine : 0
    const startLine = comment.startLine + lineDelta
    const endLine = Math.max(startLine, comment.endLine + lineDelta)
    if (endLine < viewportY || startLine > viewportEnd) {
      continue
    }
    const startRow = clamp(startLine - viewportY, 0, rows - 1)
    const endRow = clamp(endLine - viewportY, startRow, rows - 1)
    markers.push({
      comment,
      top: screenRect.top + startRow * rowHeight,
      height: Math.max(rowHeight, (endRow - startRow + 1) * rowHeight),
      startRow,
      endRow
    })
  }
  return markers
}
