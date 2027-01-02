import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import { findLastUsed, trackLastUsed } from '../../../diff-comments/note-edit-focus'

/** A place in the text, and how far below the top of the view it was. */
export type HeldDiffLine = { line: number; column: number; lineCount: number; inView: number }

/** The note box or the character used last, or else the first line of code in view. */
export function findHeldDiffLine(
  modified: editor.ICodeEditor,
  used: Element | null | undefined,
  top: number,
  height: number
): HeldDiffLine | null {
  const lineCount = modified.getModel()?.getLineCount() ?? 0
  const isInView = (y: number, size = 0): boolean => y + size >= top && y < top + height
  const hold = (line: number, column: number): HeldDiffLine => ({
    line,
    column,
    lineCount,
    inView: modified.getTopForPosition(line, column) - top
  })
  let from = top
  if (used && modified.getContainerDomNode().contains(used)) {
    const note = used.closest<HTMLElement>('.orca-diff-comment-inline')
    const caret = modified.getPosition()
    if (!note && caret && isInView(modified.getTopForPosition(caret.lineNumber, caret.column))) {
      return hold(caret.lineNumber, caret.column)
    }
    // Where Monaco drew it, which a hidden tab still knows.
    const noteTop = Number.parseFloat(note?.style.top ?? '')
    if (isInView(noteTop, Number.parseFloat(note?.style.height ?? ''))) {
      from = noteTop - 1
    }
  }
  // The last line that starts above it.
  let line = 0
  for (let step = 2 ** 20; step >= 1; step /= 2) {
    if (line + step <= lineCount && modified.getTopForLineNumber(line + step) < from) {
      line += step
    }
  }
  if (from > 0 && from === top && isInView(modified.getTopForLineNumber(line + 1))) {
    return hold(line + 1, 1)
  }
  // A note hangs under the line above it. So does what is in view when no line starts there.
  return line > 0 ? hold(line, Infinity) : null
}

/** Where to scroll to keep it in place; null once lines came or went, as its number can mean another line then. */
export function findHeldScrollTop(modified: editor.ICodeEditor, held: HeldDiffLine): number | null {
  return modified.getModel()?.getLineCount() === held.lineCount
    ? modified.getTopForPosition(held.line, held.column) - held.inView
    : null
}

/** Calls `put` with each new layout, before it paints, until 15 frames went by without one. */
export function followLayout(modified: editor.ICodeEditor, put: () => void, end: () => void): void {
  let frame = 0
  const wait = (frames: number): void => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (frames > 0) {
        wait(frames - 1)
      } else if (hasLayoutBox(modified.getContainerDomNode())) {
        // A hidden tab is laid out again when it shows.
        changes.forEach((change) => change.dispose())
        end()
      }
    })
  }
  const onLayout = (): void => {
    wait(15)
    // After Monaco's own scroll correction.
    queueMicrotask(() => hasLayoutBox(modified.getContainerDomNode()) && put())
  }
  // Lines can wrap and unwrap to the same height, which isn't a new content size.
  const changes = [modified.onDidLayoutChange(onLayout), modified.onDidContentSizeChange(onLayout)]
  onLayout()
}

/** While a new width or Wrap is laid out, keeps what was used last where it is, or else the first line. */
export function useHeldDiffLine(
  modified: editor.ICodeEditor | null,
  diffWordWrap: boolean | undefined
): RefObject<HTMLDivElement | null> {
  const paneRef = useRef<HTMLDivElement | null>(null)
  const holdRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => holdRef.current?.(), [diffWordWrap])
  useLayoutEffect(() => {
    // Made before Monaco's own observer, so it still sees the old layout.
    const observer = new ResizeObserver(() => holdRef.current?.())
    if (paneRef.current) {
      trackLastUsed(paneRef.current)
      observer.observe(paneRef.current)
    }
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const pane = paneRef.current
    if (!pane || !modified) {
      return
    }
    let held: HeldDiffLine | null = null
    const put = (): void => {
      const own = held
      const top = own && findHeldScrollTop(modified, own)
      if (top !== null) {
        modified.setScrollTop(top)
        held = own
      }
    }
    holdRef.current = () => {
      if (!held) {
        const { height } = modified.getLayoutInfo()
        held = findHeldDiffLine(modified, findLastUsed(pane), modified.getScrollTop(), height)
        if (held) {
          followLayout(modified, put, () => {
            held = null
          })
        }
      }
    }
    // A scroll that comes with no new size is the person's: a wheel, a key, find, the next change.
    const scrolls = modified.onDidScrollChange((event) => {
      if (!event.scrollHeightChanged && !event.scrollWidthChanged) {
        held = null
      }
    })
    return () => {
      holdRef.current = null
      scrolls.dispose()
    }
  }, [modified])
  return paneRef
}
