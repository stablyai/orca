import type { EditorView } from '@tiptap/pm/view'

/**
 * Captures `anchorPos` when it is on screen, else the document position at the top of the viewport.
 * The returned function scrolls it back to the same offset after a reflow, and returns false once
 * the document has changed.
 */
function captureRichMarkdownReadingPosition(
  view: EditorView,
  container: HTMLElement,
  anchorPos: number | undefined
): (() => boolean) | null {
  if (container.clientHeight === 0) {
    return null
  }
  const rect = container.getBoundingClientRect()
  // An off-screen anchor (a long selection, or the shortcut on scrolled-away text) would leave the
  // visible text free to shift.
  const pos =
    anchorPos !== undefined && isRichMarkdownPosInRect(view, anchorPos, rect)
      ? anchorPos
      : getRichMarkdownViewportTopPos(view, rect)
  if (pos === undefined) {
    return null
  }
  const doc = view.state.doc
  const offset = view.coordsAtPos(pos).top - rect.top
  return () => {
    if (view.isDestroyed || view.state.doc !== doc) {
      return false
    }
    // A hidden pane has no geometry; keep the position for when it lays out again.
    if (container.clientHeight > 0) {
      container.scrollTop +=
        view.coordsAtPos(pos).top - container.getBoundingClientRect().top - offset
    }
    return true
  }
}

function isRichMarkdownPosInRect(view: EditorView, pos: number, rect: DOMRect): boolean {
  const { top, bottom } = view.coordsAtPos(pos)
  return top >= rect.top && bottom <= rect.bottom
}

function getRichMarkdownViewportTopPos(view: EditorView, rect: DOMRect): number | undefined {
  // Probe at the text column's start: the editor's centring padding is not part of any line.
  const textLeft =
    view.dom.getBoundingClientRect().left +
    Number.parseFloat(getComputedStyle(view.dom).paddingLeft)
  const left = Math.max(rect.left, textLeft) + 1
  return view.posAtCoords({ left, top: rect.top + 1 })?.pos
}

/**
 * Keeps the reading position through editor width changes (the container opts out of native
 * scroll anchoring) until the user scrolls or edits. Returns a function that stops holding it.
 */
export function holdRichMarkdownReadingPosition(
  view: EditorView,
  container: HTMLElement,
  anchorPos: number | undefined
): (() => void) | undefined {
  const restore = captureRichMarkdownReadingPosition(view, container, anchorPos)
  if (!restore) {
    return undefined
  }
  let ownScrollTop = container.scrollTop
  const stop = (): void => {
    observer.disconnect()
    container.removeEventListener('scroll', onScroll)
  }
  const onScroll = (): void => {
    const { scrollTop } = container
    if (scrollTop === ownScrollTop) {
      return
    }
    // Why: widening shortens the text, and the browser clamps scrollTop before the observer can restore it.
    const clamped =
      scrollTop < ownScrollTop && scrollTop >= container.scrollHeight - container.clientHeight - 1
    if (!clamped) {
      stop()
    }
  }
  // Runs after layout and before paint, so each frame of a width transition paints re-anchored.
  const observer = new ResizeObserver(() => {
    if (!restore()) {
      stop()
      return
    }
    ownScrollTop = container.scrollTop
  })
  observer.observe(view.dom)
  container.addEventListener('scroll', onScroll, { passive: true })
  return stop
}
