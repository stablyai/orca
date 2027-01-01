import type { Dispatch, SetStateAction } from 'react'
import type { Editor } from '@tiptap/react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { RichMarkdownAnnotationHighlightRange } from './rich-markdown-annotation-highlight'
import {
  getRichMarkdownLineRangeFromBlocks,
  getRichMarkdownRangeBounds,
  getRichMarkdownRangeStart
} from './rich-markdown-range-bounds'
import type { RichMarkdownReviewNotePosition } from './rich-markdown-review-note-layout'
import { findRichMarkdownSelectedTextRanges } from './rich-markdown-review-text-ranges'
import { getRichMarkdownSelectionVisibleText } from './rich-markdown-visible-text-map'
import {
  getRichMarkdownCommentBlocks,
  getRichMarkdownSerializedCommentBlocks,
  mayCountSerializedLines,
  type RichMarkdownCommentBlock
} from './rich-markdown-comment-blocks'

const RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX = 24
const RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX = 8
const RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX = 6
const RICH_MARKDOWN_ANNOTATION_RAIL_GAP_PX = 4
const RICH_MARKDOWN_ANNOTATION_POPOVER_MIN_HEIGHT_PX = 220

export type RichMarkdownSelectionPointerAnchor = {
  x: number
  y: number
  detail: number
}

type RichMarkdownComposerState = {
  lineNumber: number
  startLine?: number
}

export type RichMarkdownAnnotationTarget = RichMarkdownComposerState & {
  from: number
  to: number
  selectedText: string
  top: number
  buttonTop: number
  buttonLeft: number
  /** Text a box that comes back after its view left starts with. */
  body?: string
  /** That text was being typed when the view left, so the box takes the keyboard back. */
  inUse?: boolean
}

export function clampRichMarkdownAnnotationTarget(
  editor: Editor,
  target: RichMarkdownAnnotationTarget
): RichMarkdownAnnotationTarget | null {
  const maxPos = Math.max(1, editor.state.doc.content.size)
  const from = Math.max(1, Math.min(target.from, maxPos))
  const to = Math.max(1, Math.min(target.to, maxPos))
  const clampedFrom = Math.min(from, to)
  const clampedTo = Math.max(from, to)
  if (clampedFrom === clampedTo) {
    return null
  }
  return { ...target, from: clampedFrom, to: clampedTo }
}

export function clearRichMarkdownNotePositions(
  setNotePositions: Dispatch<SetStateAction<RichMarkdownReviewNotePosition[]>>
): void {
  setNotePositions((current) => (current.length === 0 ? current : []))
}

export function getRichMarkdownAnnotationHighlightRanges(
  editor: Editor,
  comments: readonly DiffComment[],
  markdownSourceLineOffset: number
): RichMarkdownAnnotationHighlightRange[] {
  if (comments.length === 0) {
    return []
  }
  const blocks = getRichMarkdownCommentBlocks(editor)
  return comments.flatMap((comment) =>
    getRichMarkdownAnnotationHighlightRangesForComment(
      editor,
      comment,
      markdownSourceLineOffset,
      blocks
    )
  )
}

export function getRichMarkdownAnnotationHighlightRangesForComment(
  editor: Editor,
  comment: Pick<DiffComment, 'countsFileLines' | 'lineNumber' | 'selectedText' | 'startLine'>,
  markdownSourceLineOffset: number,
  prebuiltBlocks?: readonly RichMarkdownCommentBlock[]
): RichMarkdownAnnotationHighlightRange[] {
  const selectedText = comment.selectedText?.trim()
  if (!selectedText) {
    return []
  }
  const bodyLineNumber = Math.max(1, comment.lineNumber - markdownSourceLineOffset)
  const readFileBlocks = () => prebuiltBlocks ?? getRichMarkdownCommentBlocks(editor)
  const readSerializedBlocks = () => getRichMarkdownSerializedCommentBlocks(editor)
  for (const readBlocks of mayCountSerializedLines(comment)
    ? [readSerializedBlocks, readFileBlocks]
    : [readFileBlocks]) {
    const block = readBlocks().find(
      (candidate) => candidate.startLine <= bodyLineNumber && bodyLineNumber <= candidate.endLine
    )
    if (block) {
      const blockRanges = findRichMarkdownSelectedTextRanges({
        editor,
        selectedText,
        from: block.from,
        to: block.to
      })
      if (blockRanges.length > 0) {
        return blockRanges
      }
    }
  }
  return findRichMarkdownSelectedTextRanges({ editor, selectedText })
}

export function getRichMarkdownCommentAtPos(
  editor: Editor,
  comments: readonly DiffComment[],
  markdownSourceLineOffset: number,
  pos: number
): DiffComment | null {
  if (comments.length === 0) {
    return null
  }
  const blocks = getRichMarkdownCommentBlocks(editor)
  return (
    comments.find((comment) =>
      getRichMarkdownAnnotationHighlightRangesForComment(
        editor,
        comment,
        markdownSourceLineOffset,
        blocks
      ).some((range) => range.from <= pos && pos <= range.to)
    ) ?? null
  )
}

export function getRichMarkdownCommentAnchorTop(
  editor: Editor,
  comment: DiffComment,
  block: RichMarkdownCommentBlock,
  containerRect: DOMRect,
  containerScrollTop: number,
  markdownSourceLineOffset: number,
  prebuiltBlocks?: readonly RichMarkdownCommentBlock[]
): number | null {
  try {
    const ranges = getRichMarkdownAnnotationHighlightRangesForComment(
      editor,
      comment,
      markdownSourceLineOffset,
      prebuiltBlocks
    )
    // Sort range notes by selection start so overlapping ranges ending on the same line remain in source order.
    const anchorPos = getRichMarkdownRangeStart(ranges) ?? block.from
    const coords = editor.view.coordsAtPos(
      Math.max(1, Math.min(anchorPos, editor.state.doc.content.size))
    )
    return coords.top - containerRect.top + containerScrollTop
  } catch {
    return null
  }
}

function getRichMarkdownSelectionRange(editor: Editor): RichMarkdownComposerState {
  const blocks = getRichMarkdownCommentBlocks(editor)
  const { from, to, empty } = editor.state.selection
  const selectedBlocks = empty
    ? blocks.filter((block) => block.from <= from && from <= block.to)
    : blocks.filter((block) => from <= block.to && to >= block.from)
  const targetBlocks = selectedBlocks.length > 0 ? selectedBlocks : [blocks[0]!]
  return getRichMarkdownLineRangeFromBlocks(targetBlocks) ?? { lineNumber: 1 }
}

export function hasRichMarkdownCommentForRange(
  comments: readonly DiffComment[],
  target: Pick<RichMarkdownAnnotationTarget, 'lineNumber' | 'selectedText' | 'startLine'>,
  markdownSourceLineOffset: number
): boolean {
  const startLine = (target.startLine ?? target.lineNumber) + markdownSourceLineOffset
  const endLine = target.lineNumber + markdownSourceLineOffset
  const selectedText = target.selectedText.trim()
  return comments.some((comment) => {
    const commentStartLine = comment.startLine ?? comment.lineNumber
    return (
      commentStartLine === startLine &&
      comment.lineNumber === endLine &&
      (comment.selectedText?.trim() ?? '') === selectedText
    )
  })
}

function getCurrentRichMarkdownSelectionRects(
  root: HTMLElement
): { bounds: DOMRect; rects: DOMRect[] } | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) {
    return null
  }
  const unionRect = range.getBoundingClientRect()
  const clientRects = Array.from(range.getClientRects()).filter(
    (candidate) => candidate.width > 0 && candidate.height > 0
  )
  const rects =
    clientRects.length > 0
      ? clientRects
      : unionRect.width > 0 || unionRect.height > 0
        ? [unionRect]
        : []
  if (rects.length === 0) {
    return null
  }
  const bounds = unionRect.width > 0 || unionRect.height > 0 ? unionRect : rects[0]!
  return { bounds, rects }
}

function getRichMarkdownAnnotationButtonPlacement({
  editor,
  rects,
  rootRect,
  viewport,
  viewportTop,
  viewportLeft,
  viewportWidth,
  viewportHeight,
  pointer
}: {
  editor: Editor
  rects: readonly DOMRect[]
  rootRect: DOMRect
  viewport: HTMLElement
  viewportTop: number
  viewportLeft: number
  viewportWidth: number
  viewportHeight: number
  pointer: RichMarkdownSelectionPointerAnchor | null
}): { buttonTop: number; buttonLeft: number } {
  const firstRect = rects[0]!
  const lastRect = rects.at(-1)!
  const isBackward = editor.state.selection.head < editor.state.selection.anchor
  const isMultiLine = lastRect.top >= firstRect.bottom - 2
  const isRectVisible = (candidate: DOMRect): boolean =>
    viewportHeight <= 0 ||
    (candidate.bottom - rootRect.top > viewportTop &&
      candidate.top - rootRect.top < viewportTop + viewportHeight)

  const tripleClickRect =
    pointer && pointer.detail >= 3
      ? rects.find(
          (candidate) => pointer.y >= candidate.top - 4 && pointer.y <= candidate.bottom + 4
        )
      : undefined

  let anchorRect: DOMRect
  let anchorXInRoot: number
  let preferBelow = false

  if (tripleClickRect && isRectVisible(tripleClickRect)) {
    anchorRect = tripleClickRect
    anchorXInRoot =
      Math.max(tripleClickRect.left, Math.min(pointer!.x, tripleClickRect.right)) - rootRect.left
    preferBelow = isMultiLine && tripleClickRect.top > firstRect.top + 2
  } else if (isBackward) {
    anchorRect = isRectVisible(firstRect) ? firstRect : (rects.find(isRectVisible) ?? firstRect)
    anchorXInRoot = anchorRect.left - rootRect.left
  } else {
    anchorRect = isRectVisible(lastRect) ? lastRect : (rects.findLast(isRectVisible) ?? lastRect)
    anchorXInRoot = anchorRect.right - rootRect.left
    // Keep downward multi-line selections uncovered above the active end line.
    preferBelow = isMultiLine
  }

  const minTop = viewportTop + RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
  const maxTop =
    viewportHeight > 0
      ? Math.max(
          minTop,
          viewportTop +
            viewportHeight -
            RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX -
            RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
        )
      : Number.POSITIVE_INFINITY

  const aboveTop =
    anchorRect.top -
    rootRect.top -
    RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX -
    RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX
  const belowTop = anchorRect.bottom - rootRect.top + RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX
  const firstAboveTop =
    firstRect.top -
    rootRect.top -
    RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX -
    RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX
  const lastBelowTop = lastRect.bottom - rootRect.top + RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX

  let rawTop: number
  if (isMultiLine) {
    if (preferBelow) {
      rawTop =
        lastBelowTop <= maxTop ? lastBelowTop : firstAboveTop >= minTop ? firstAboveTop : belowTop
    } else {
      rawTop =
        firstAboveTop >= minTop ? firstAboveTop : lastBelowTop <= maxTop ? lastBelowTop : aboveTop
    }
  } else {
    rawTop = aboveTop >= minTop || belowTop > maxTop ? aboveTop : belowTop
  }
  const buttonTop = Math.round(Math.max(minTop, Math.min(rawTop, maxTop)))

  const minLeft = viewportLeft + RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
  let maxLeft =
    viewportWidth > 0
      ? Math.max(
          minLeft,
          viewportLeft +
            viewportWidth -
            RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX -
            RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
        )
      : Number.POSITIVE_INFINITY

  const noteLayer = viewport.querySelector<HTMLElement>('.rich-markdown-review-note-layer')
  if (noteLayer && noteLayer.offsetWidth > 0) {
    const noteLayerLeft = noteLayer.getBoundingClientRect().left - rootRect.left
    if (
      noteLayerLeft >
      minLeft + RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX + RICH_MARKDOWN_ANNOTATION_RAIL_GAP_PX
    ) {
      maxLeft = Math.min(
        maxLeft,
        noteLayerLeft -
          RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX -
          RICH_MARKDOWN_ANNOTATION_RAIL_GAP_PX
      )
    }
  }

  const preferredLeft = anchorXInRoot - RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX / 2
  const buttonLeft = Math.round(Math.max(minLeft, Math.min(preferredLeft, maxLeft)))

  return { buttonTop, buttonLeft }
}

export function getRichMarkdownAnnotationTarget(
  editor: Editor,
  root: HTMLElement,
  scroller: HTMLElement | null = root,
  pointer: RichMarkdownSelectionPointerAnchor | null = null
): RichMarkdownAnnotationTarget | null {
  if (editor.state.selection.empty) {
    return null
  }
  const selectionRects = getCurrentRichMarkdownSelectionRects(root)
  if (!selectionRects) {
    return null
  }
  const selectedText = getRichMarkdownSelectionVisibleText(editor.state)
  if (!selectedText) {
    return null
  }
  const rootRect = root.getBoundingClientRect()
  const viewport = scroller ?? root
  const viewportRect = viewport.getBoundingClientRect()
  const viewportTop = Math.max(0, viewportRect.top + viewport.clientTop - rootRect.top)
  const viewportLeft = Math.max(0, viewportRect.left + viewport.clientLeft - rootRect.left)
  const viewportHeight = viewport.clientHeight || viewportRect.height || rootRect.height
  const viewportWidth = viewport.clientWidth || viewportRect.width || rootRect.width
  const selectionTop = selectionRects.bounds.top - rootRect.top
  const selectionBottom = selectionRects.bounds.bottom - rootRect.top
  if (
    viewportHeight > 0 &&
    (selectionBottom <= viewportTop || selectionTop >= viewportTop + viewportHeight)
  ) {
    return null
  }
  const { buttonTop, buttonLeft } = getRichMarkdownAnnotationButtonPlacement({
    editor,
    rects: selectionRects.rects,
    rootRect,
    viewport,
    viewportTop,
    viewportLeft,
    viewportWidth,
    viewportHeight,
    pointer
  })
  return {
    ...getRichMarkdownSelectionRange(editor),
    from: editor.state.selection.from,
    to: editor.state.selection.to,
    selectedText,
    top: getRichMarkdownAnnotationPopoverTop(selectionTop, rootRect.height, viewportTop),
    buttonTop,
    buttonLeft
  }
}

function getRichMarkdownAnnotationPopoverTop(
  selectionTopInRoot: number,
  rootHeight: number,
  viewportTop = 0
): number {
  const minTop = viewportTop + RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
  return Math.max(
    minTop,
    Math.min(
      // Why: the draft sits in the rail beside the text, so align it with the selection's first line.
      selectionTopInRoot,
      rootHeight - RICH_MARKDOWN_ANNOTATION_POPOVER_MIN_HEIGHT_PX
    )
  )
}

/** Where a kept note reopens: on its selected text while that is still here, else the start of the block at its line. */
export function getRichMarkdownAnnotationTargetForAnchor(
  editor: Editor,
  root: HTMLElement,
  anchor: Pick<RichMarkdownAnnotationTarget, 'lineNumber' | 'selectedText' | 'startLine'>
): RichMarkdownAnnotationTarget {
  const blocks = getRichMarkdownCommentBlocks(editor)
  const bounds = getRichMarkdownRangeBounds(
    getRichMarkdownAnnotationHighlightRangesForComment(
      editor,
      { ...anchor, countsFileLines: true },
      0,
      blocks
    )
  )
  const block = blocks.find((candidate) => candidate.endLine >= anchor.lineNumber) ?? blocks.at(-1)!
  const from = bounds?.from ?? block.from
  const to = bounds?.to ?? block.from
  const lines = getRichMarkdownLineRangeFromBlocks(
    blocks.filter((candidate) => candidate.from <= to && from <= candidate.to)
  ) ?? { lineNumber: block.endLine }
  let top = RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
  let buttonLeft = RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
  try {
    const rootRect = root.getBoundingClientRect()
    const coords = editor.view.coordsAtPos(from)
    top = getRichMarkdownAnnotationPopoverTop(coords.top - rootRect.top, rootRect.height)
    buttonLeft = Math.max(
      RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX,
      Math.round(coords.left - rootRect.left)
    )
  } catch {
    // A view without layout keeps the box at the top of the rail.
  }
  return { ...lines, from, to, selectedText: anchor.selectedText, top, buttonTop: top, buttonLeft }
}
