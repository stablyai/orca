import type { Dispatch, SetStateAction } from 'react'
import type { Editor } from '@tiptap/react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import {
  richMarkdownAnnotationHighlightPluginKey,
  type RichMarkdownAnnotationHighlightRange
} from './rich-markdown-annotation-highlight'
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
const RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX = 8
const RICH_MARKDOWN_ANNOTATION_POPOVER_MIN_HEIGHT_PX = 220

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

/** The target of an open note where its passage is now; the highlight moved with edits and reloads. */
export function followRichMarkdownAnnotationTarget(
  editor: Editor,
  target: RichMarkdownAnnotationTarget
): RichMarkdownAnnotationTarget {
  const range = richMarkdownAnnotationHighlightPluginKey.getState(editor.state)?.activeRange
  const lines =
    range &&
    getRichMarkdownLineRangeFromBlocks(
      getRichMarkdownCommentBlocks(editor).filter(
        (block) => range.from <= block.to && range.to >= block.from
      )
    )
  return lines ? { ...target, ...lines, from: range.from, to: range.to } : target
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

function getCurrentRichMarkdownSelectionRect(root: HTMLElement): DOMRect | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) {
    return null
  }
  const rect = range.getBoundingClientRect()
  if (rect.width > 0 || rect.height > 0) {
    return rect
  }
  return Array.from(range.getClientRects()).find((candidate) => candidate.width > 0) ?? null
}

function getRichMarkdownAnnotationButtonTop(
  selectionBottomInRoot: number,
  rootHeight: number
): number {
  const preferredTop = selectionBottomInRoot + RICH_MARKDOWN_ANNOTATION_SELECTION_GAP_PX
  const maxTop = Math.max(
    RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX,
    rootHeight - RICH_MARKDOWN_ANNOTATION_BUTTON_SIZE_PX - RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX
  )
  return Math.max(RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX, Math.min(preferredTop, maxTop))
}

export function getRichMarkdownAnnotationTarget(
  editor: Editor,
  root: HTMLElement
): RichMarkdownAnnotationTarget | null {
  if (editor.state.selection.empty) {
    return null
  }
  const rect = getCurrentRichMarkdownSelectionRect(root)
  if (!rect) {
    return null
  }
  const selectedText = getRichMarkdownSelectionVisibleText(editor.state)
  if (!selectedText) {
    return null
  }
  const rootRect = root.getBoundingClientRect()
  // Clamp the add-note button to the visible shell when long selections extend below it.
  const buttonTop = getRichMarkdownAnnotationButtonTop(rect.bottom - rootRect.top, rootRect.height)
  return {
    ...getRichMarkdownSelectionRange(editor),
    from: editor.state.selection.from,
    to: editor.state.selection.to,
    selectedText,
    top: getRichMarkdownAnnotationPopoverTop(rect.top - rootRect.top, rootRect.height),
    buttonTop
  }
}

function getRichMarkdownAnnotationPopoverTop(
  selectionTopInRoot: number,
  rootHeight: number
): number {
  return Math.max(
    RICH_MARKDOWN_ANNOTATION_EDGE_PADDING_PX,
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
  try {
    const rootRect = root.getBoundingClientRect()
    top = getRichMarkdownAnnotationPopoverTop(
      editor.view.coordsAtPos(from).top - rootRect.top,
      rootRect.height
    )
  } catch {
    // A view without layout keeps the box at the top of the rail.
  }
  return { ...lines, from, to, selectedText: anchor.selectedText, top, buttonTop: top }
}
