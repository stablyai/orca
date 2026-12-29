/** Marks the explorer viewport while its rows are moving under a stationary pointer. */
export const FILE_EXPLORER_SCROLLING_ATTR = 'data-file-explorer-scrolling'

const FILE_EXPLORER_DRAGGING_ATTR = 'data-file-explorer-dragging'

/** How long after the last scroll event before row hover is allowed again. */
export const FILE_EXPLORER_SCROLL_HOVER_IDLE_MS = 120

const FILE_EXPLORER_DRAG_IDLE_MS = 500

/**
 * Suppress row hover for the whole gesture, including wheel scrolling and the
 * browser's middle-button autoscroll. Both move rows under a pointer that does
 * not move, and `transition-colors` turns each brief :hover into a strobe (#22692).
 */
export function bindFileExplorerScrollHover(container: HTMLElement): () => void {
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let dragIdleTimer: ReturnType<typeof setTimeout> | null = null

  const clearDragIdleTimer = (): void => {
    if (dragIdleTimer !== null) {
      clearTimeout(dragIdleTimer)
      dragIdleTimer = null
    }
  }

  const markDragging = (): void => {
    container.setAttribute(FILE_EXPLORER_DRAGGING_ATTR, '')
    clearDragIdleTimer()
    dragIdleTimer = setTimeout(() => {
      dragIdleTimer = null
      container.removeAttribute(FILE_EXPLORER_DRAGGING_ATTR)
    }, FILE_EXPLORER_DRAG_IDLE_MS)
  }

  const startDragging = (): void => {
    clearDragIdleTimer()
    container.setAttribute(FILE_EXPLORER_DRAGGING_ATTR, '')
  }

  const endDragging = (): void => {
    clearDragIdleTimer()
    container.removeAttribute(FILE_EXPLORER_DRAGGING_ATTR)
  }

  const markScrolling = (): void => {
    container.setAttribute(FILE_EXPLORER_SCROLLING_ATTR, '')
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
    }
    idleTimer = setTimeout(() => {
      idleTimer = null
      container.removeAttribute(FILE_EXPLORER_SCROLLING_ATTR)
    }, FILE_EXPLORER_SCROLL_HOVER_IDLE_MS)
  }

  container.addEventListener('scroll', markScrolling, { passive: true })
  container.addEventListener('dragstart', startDragging, true)
  container.addEventListener('dragenter', markDragging, true)
  container.addEventListener('dragover', markDragging, true)
  container.addEventListener('drop', endDragging, true)
  container.addEventListener('dragend', endDragging, true)
  return () => {
    container.removeEventListener('scroll', markScrolling)
    container.removeEventListener('dragstart', startDragging, true)
    container.removeEventListener('dragenter', markDragging, true)
    container.removeEventListener('dragover', markDragging, true)
    container.removeEventListener('drop', endDragging, true)
    container.removeEventListener('dragend', endDragging, true)
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
    }
    clearDragIdleTimer()
    container.removeAttribute(FILE_EXPLORER_SCROLLING_ATTR)
    container.removeAttribute(FILE_EXPLORER_DRAGGING_ATTR)
  }
}
