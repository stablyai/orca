import type { editor as monacoEditor } from 'monaco-editor'
// Why: a value import of 'monaco-editor' here would evaluate Monaco ahead of its NLS pack
// (see monaco-nls-import-order.test.ts); the enum module carries no localized labels.
import { EditorOption } from 'monaco-editor/esm/vs/editor/common/standalone/standaloneEnums.js'
import type { RefObject } from 'react'
import { getDiffCommentPopoverTop } from './diff-comment-popover-position'
import { toDiffCommentLineTarget } from './diff-comment-line-range'
import {
  getGutterPressLine,
  installDiffCommentRangeDrag,
  type DiffCommentRangeDragHandle
} from './diff-comment-range-drag'

// Monaco glyph decorations don't expose usable click events, so we own an absolutely-positioned "+" button that follows the hovered line.

// Fixed 18px square on normal line-heights; shrink to fit narrow glyph margins at small zooms.
const BUTTON_SIZE = 18
const MIN_BUTTON_SIZE = 8
const FALLBACK_LEFT_PX = 4

type AddButtonGeometry = {
  left: number
  size: number
}

function getAddButtonGeometry(layoutInfo: monacoEditor.EditorLayoutInfo): AddButtonGeometry {
  if (layoutInfo.glyphMarginWidth <= 0) {
    return { left: layoutInfo.glyphMarginLeft + FALLBACK_LEFT_PX, size: BUTTON_SIZE }
  }
  const size = Math.max(
    MIN_BUTTON_SIZE,
    Math.min(BUTTON_SIZE, Math.floor(layoutInfo.glyphMarginWidth))
  )
  const left = Math.max(
    layoutInfo.glyphMarginLeft,
    Math.floor(layoutInfo.glyphMarginLeft + (layoutInfo.glyphMarginWidth - size) / 2)
  )
  return { left, size }
}

type AddButtonOverlayArgs = {
  editor: monacoEditor.ICodeEditor
  editorDomNode: HTMLElement
  addButtonLabel: string
  commentableLineSet: Set<number> | null
  // The hovered line survives model-swap rebuilds so a press on the parked button still has an anchor.
  hoverLineRef: RefObject<number | null>
  onAddCommentClickRef: RefObject<
    (args: { lineNumber: number; startLine?: number; top: number }) => void
  >
}

export type DiffCommentAddButtonOverlayHandle = {
  dispose: () => void
  setPendingRange: DiffCommentRangeDragHandle['setPendingRange']
  isDragging: DiffCommentRangeDragHandle['isDragging']
}

export function installDiffCommentAddButtonOverlay({
  editor,
  editorDomNode,
  addButtonLabel,
  commentableLineSet,
  hoverLineRef,
  onAddCommentClickRef
}: AddButtonOverlayArgs): DiffCommentAddButtonOverlayHandle {
  const plus = document.createElement('button')
  plus.type = 'button'
  plus.className = 'orca-diff-comment-add-btn'
  plus.title = addButtonLabel
  plus.setAttribute('aria-label', addButtonLabel)
  plus.innerHTML =
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>'
  plus.style.display = 'none'
  editorDomNode.appendChild(plus)

  const getLineHeight = (): number => {
    const h = editor.getOption(EditorOption.lineHeight)
    return typeof h === 'number' && h > 0 ? h : 19
  }

  // Cache last-applied styles so positionAtLine skips redundant DOM writes on high-freq mousemove (restyling under the cursor flickers).
  let lastTop: number | null = null
  let lastLeft: number | null = null
  let lastSize: number | null = null
  let lastDisplay: string | null = null
  let dragging = false

  const setDisplay = (value: string): void => {
    if (lastDisplay === value) {
      return
    }
    plus.style.display = value
    lastDisplay = value
  }

  const syncButtonGeometry = (): number => {
    const { left, size } = getAddButtonGeometry(editor.getLayoutInfo())
    if (left !== lastLeft) {
      plus.style.left = `${left}px`
      lastLeft = left
    }
    if (size !== lastSize) {
      plus.style.width = `${size}px`
      plus.style.height = `${size}px`
      lastSize = size
    }
    return size
  }

  const canCommentOnLine = (lineNumber: number): boolean => {
    return commentableLineSet === null || commentableLineSet.has(lineNumber)
  }

  const positionAtLine = (lineNumber: number): void => {
    const size = syncButtonGeometry()
    const lineTop = editor.getTopForLineNumber(lineNumber) - editor.getScrollTop()
    const top = Math.round(lineTop + (getLineHeight() - size) / 2)
    if (top !== lastTop) {
      plus.style.top = `${top}px`
      lastTop = top
    }
    setDisplay('flex')
  }

  syncButtonGeometry()

  const rangeDrag = installDiffCommentRangeDrag({
    editor,
    editorDomNode,
    commentableLineSet,
    // Presses on the overlay have no Monaco gutter position; use its parked line.
    resolvePressLine: (event) =>
      event.target instanceof Node && plus.contains(event.target)
        ? hoverLineRef.current
        : getGutterPressLine(editor, event),
    onDragChange: ({ dragging: isDragging, focusLine }) => {
      dragging = isDragging
      // Disable hit testing during selection drag to avoid a hole in the swept band; keep following the growing endpoint as feedback.
      plus.style.pointerEvents = isDragging ? 'none' : ''
      editorDomNode.classList.toggle('orca-diff-comment-range-dragging', isDragging)
      if (isDragging && focusLine !== null) {
        hoverLineRef.current = focusLine
        positionAtLine(focusLine)
      }
    },
    onCommit: (range) => {
      const top = getDiffCommentPopoverTop(editor, range.endLine, getLineHeight())
      if (top == null) {
        return
      }
      onAddCommentClickRef.current({ ...toDiffCommentLineTarget(range), top })
    }
  })

  const onMouseMove = editor.onMouseMove((e) => {
    if (dragging) {
      return
    }
    // Monaco reports null position over our "+" button; hiding on null would flicker-loop, so keep it visible while the cursor's on it.
    const srcEvent = e.event?.browserEvent as MouseEvent | undefined
    if (srcEvent && plus.contains(srcEvent.target as Node)) {
      return
    }
    const ln = e.target.position?.lineNumber ?? null
    if (ln == null || !canCommentOnLine(ln)) {
      hoverLineRef.current = null
      setDisplay('none')
      return
    }
    hoverLineRef.current = ln
    positionAtLine(ln)
  })
  // Keep hoverLineRef on mouse-leave: Monaco's content-area leave fires before the button's, so a click in that gap still resolves to the last-hovered line.
  const onMouseLeave = editor.onMouseLeave(() => {
    if (!dragging) {
      setDisplay('none')
    }
  })
  const onScroll = editor.onDidScrollChange(() => {
    if (!dragging && lastDisplay === 'flex' && hoverLineRef.current != null) {
      positionAtLine(hoverLineRef.current)
    }
  })
  const onLayoutChange = editor.onDidLayoutChange(() => {
    if ((dragging || lastDisplay === 'flex') && hoverLineRef.current != null) {
      positionAtLine(hoverLineRef.current)
    } else {
      syncButtonGeometry()
    }
  })

  const disposables = [onMouseMove, onMouseLeave, onScroll, onLayoutChange]

  return {
    dispose: () => {
      for (const d of disposables) {
        d.dispose()
      }
      rangeDrag.dispose()
      editorDomNode.classList.remove('orca-diff-comment-range-dragging')
      plus.remove()
    },
    setPendingRange: rangeDrag.setPendingRange,
    isDragging: rangeDrag.isDragging
  }
}
