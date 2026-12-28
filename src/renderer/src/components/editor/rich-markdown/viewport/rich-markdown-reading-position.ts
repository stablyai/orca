import type { EditorView } from '@tiptap/pm/view'
import type { Editor, EditorEvents } from '@tiptap/react'
import { richMarkdownScrollGeneration } from './rich-markdown-viewport'

const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'])

export function preserveRichMarkdownPositionOnResize(
  editor: Editor,
  container: HTMLElement,
  layout: HTMLElement
): () => void {
  let width = layout.clientWidth
  let scrollTop = 0
  let navigationGeneration = richMarkdownScrollGeneration(container)
  let newerIntent = false
  let restore: (() => boolean) | null = null

  const remember = (): void => {
    scrollTop = container.scrollTop
    navigationGeneration = richMarkdownScrollGeneration(container)
    restore =
      scrollTop > 0 ? captureRichMarkdownReadingPosition(editor.view, container, undefined) : null
  }
  remember()
  const onIntent = (): void => {
    if (layout.clientWidth !== width) {
      newerIntent = true
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      SCROLL_KEYS.has(event.key) &&
      event.target instanceof Node &&
      container.contains(event.target)
    ) {
      onIntent()
    }
  }
  // Not 'scroll': capturing hit-tests, which takes milliseconds in a document full of equations.
  const onScrollEnd = (): void => {
    // A width change can clamp scrollTop before ResizeObserver delivers it.
    if (container.scrollTop !== scrollTop && layout.clientWidth === width) {
      remember()
    }
  }
  // Not 'update': reloads from disk suppress it.
  const onTransaction = ({ transaction }: EditorEvents['transaction']): void => {
    if (transaction.docChanged && layout.clientWidth === width) {
      remember()
    }
  }
  const observer = new ResizeObserver(() => {
    const nextWidth = layout.clientWidth
    if (editor.isDestroyed) {
      return
    }
    // Only the content's height changed, e.g. an image loaded or the font zoomed.
    if (nextWidth === width) {
      remember()
      return
    }
    const wasVisible = width > 0
    width = nextWidth
    const currentScrollTop = container.scrollTop
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
    const navigationChanged = richMarkdownScrollGeneration(container) !== navigationGeneration
    // Keep the anchor through browser clamping, but don't undo a newer scroll or jump.
    const clamped = currentScrollTop < scrollTop && Math.abs(currentScrollTop - maxScrollTop) < 1
    const scrollChanged = currentScrollTop !== scrollTop && !clamped
    if (
      width > 0 &&
      wasVisible &&
      !newerIntent &&
      !navigationChanged &&
      !scrollChanged &&
      restore?.()
    ) {
      scrollTop = container.scrollTop
      navigationGeneration = richMarkdownScrollGeneration(container)
    } else {
      remember()
    }
    newerIntent = false
  })
  observer.observe(layout)
  observer.observe(editor.view.dom)
  container.addEventListener('scrollend', onScrollEnd)
  container.addEventListener('wheel', onIntent, { passive: true })
  container.addEventListener('touchstart', onIntent, { passive: true })
  container.addEventListener('keydown', onKeyDown)
  editor.on('transaction', onTransaction)
  return () => {
    observer.disconnect()
    container.removeEventListener('scrollend', onScrollEnd)
    container.removeEventListener('wheel', onIntent)
    container.removeEventListener('touchstart', onIntent)
    container.removeEventListener('keydown', onKeyDown)
    editor.off('transaction', onTransaction)
  }
}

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
