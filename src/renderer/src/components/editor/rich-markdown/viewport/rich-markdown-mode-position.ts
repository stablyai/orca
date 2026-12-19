import type { RefObject } from 'react'
import type { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import {
  getRichMarkdownSourceLineBlocks,
  type RichMarkdownSourceLineBlock
} from '../document/rich-markdown-block-source'
import { autoFocusRichEditor } from '../instance/rich-markdown-auto-focus'
import { getRichMarkdownCommentBlocks } from '../review/rich-markdown-comment-blocks'

export function sharedMarkdownModeKey(scrollCacheKey: string): string | null {
  return scrollCacheKey.endsWith(':rich') ? scrollCacheKey.slice(0, -':rich'.length) : null
}

function positionBlocks(editor: Editor): readonly RichMarkdownSourceLineBlock[] {
  return getRichMarkdownSourceLineBlocks(editor) ?? getRichMarkdownCommentBlocks(editor)
}

// Multi-line blocks have source bounds but no exact mapping for the text between them.
function interpolate(value: number, from: number, to: number, start: number, end: number): number {
  if (value <= from || to <= from || end <= start) {
    return start
  }
  const fraction = Math.min(1, (value - from) / (to - from))
  return start + Math.round(fraction * (end - start))
}

export function richMarkdownPosToSourceLine(
  editor: Editor,
  pos: number,
  markdownSourceLineOffset = 0
): number {
  const blocks = positionBlocks(editor)
  const block = blocks.find((item) => item.to >= pos) ?? blocks.at(-1)
  const line = block ? interpolate(pos, block.from, block.to, block.startLine, block.endLine) : 1
  return Math.max(1, line + markdownSourceLineOffset)
}

export function sourceLineToRichMarkdownPos(
  editor: Editor,
  rawLine: number,
  markdownSourceLineOffset = 0
): number {
  const bodyLine = Math.max(1, rawLine - markdownSourceLineOffset)
  const blocks = positionBlocks(editor)
  const block = blocks.find((item) => item.endLine >= bodyLine) ?? blocks.at(-1)
  const { doc } = editor.state
  // Fallback comment ranges can end between blocks, where Selection.near favors the next block.
  const endPos =
    block && block.to > block.from && doc.resolve(Math.min(block.to, doc.content.size)).depth === 0
      ? block.to - 1
      : (block?.to ?? 0)
  const pos = block ? interpolate(bodyLine, block.startLine, block.endLine, block.from, endPos) : 0
  return Selection.near(doc.resolve(Math.min(Math.max(0, pos), doc.content.size))).from
}

function topVisiblePosition(editor: Editor, container: HTMLElement, rect: DOMRect): number {
  const blocks = positionBlocks(editor)
  if (container.scrollTop <= 1) {
    return blocks[0]?.from ?? 1
  }
  const { view } = editor
  const textLeft =
    view.dom.getBoundingClientRect().left +
    (Number.parseFloat(getComputedStyle(view.dom).paddingLeft) || 0)
  const left = Math.max(rect.left, textLeft) + 1
  for (const offset of [1, 12, 28]) {
    const hit = view.posAtCoords({ left, top: rect.top + offset })
    if (hit) {
      return hit.pos
    }
  }

  // A gap between paragraphs may have no caret position at the text column.
  const next = blocks.find(({ from }) => {
    const { top, bottom } = view.coordsAtPos(from)
    return top >= rect.top || bottom > rect.top
  })
  return next?.from ?? blocks.at(-1)?.from ?? 1
}

export function captureRichMarkdownModePosition(
  editor: Editor,
  container: HTMLElement,
  markdownSourceLineOffset = 0
): { topLine: number; cursorLine: number } | null {
  if (editor.isDestroyed || container.clientHeight === 0) {
    return null
  }
  const rect = container.getBoundingClientRect()
  const topPos = topVisiblePosition(editor, container, rect)
  const topLine = richMarkdownPosToSourceLine(editor, topPos, markdownSourceLineOffset)
  const { head } = editor.state.selection
  const { top } = editor.view.coordsAtPos(head)
  const cursorLine =
    top >= rect.top && top <= rect.bottom
      ? richMarkdownPosToSourceLine(editor, head, markdownSourceLineOffset)
      : topLine
  return { topLine, cursorLine }
}

export function applyRichMarkdownModePosition({
  editor,
  container,
  topLine,
  cursorLine = topLine,
  markdownSourceLineOffset = 0,
  rootRef,
  cancelAutoFocusRef
}: {
  editor: Editor
  container: HTMLElement
  topLine: number
  cursorLine?: number
  markdownSourceLineOffset?: number
  rootRef: RefObject<HTMLDivElement | null>
  cancelAutoFocusRef: RefObject<(() => void) | null>
}): void {
  const topPos = sourceLineToRichMarkdownPos(editor, topLine, markdownSourceLineOffset)
  const cursorPos =
    cursorLine === topLine
      ? topPos
      : sourceLineToRichMarkdownPos(editor, cursorLine, markdownSourceLineOffset)
  const offset = editor.view.coordsAtPos(topPos).top - container.getBoundingClientRect().top
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
  container.scrollTop = Math.min(maxScrollTop, Math.max(0, container.scrollTop + offset))

  const selection = Selection.near(editor.state.doc.resolve(cursorPos))
  editor.view.dispatch(editor.state.tr.setSelection(selection).setMeta('addToHistory', false))
  cancelAutoFocusRef.current?.()
  cancelAutoFocusRef.current = autoFocusRichEditor(editor, rootRef.current, {
    position: selection.from
  })
}
