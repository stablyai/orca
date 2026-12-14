import type { Editor } from '@tiptap/core'

type ScrollAnchor = { block: Element; fraction: number; viewTop: number }

function topVisibleBlock(dom: HTMLElement, top: number): Element | null {
  const blocks = dom.children
  let low = 0
  let high = blocks.length - 1
  let found: Element | null = null
  while (low <= high) {
    const middle = (low + high) >> 1
    const block = blocks[middle]!
    if (block.getBoundingClientRect().bottom > top) {
      found = block
      high = middle - 1
    } else {
      low = middle + 1
    }
  }
  return found
}

/** Keeps the passage at the top of the view in place when a width change re-wraps the document. */
export function keepRichMarkdownScrollAnchorOnResize(
  editor: Editor,
  container: HTMLElement
): () => void {
  const dom = editor.view.dom
  const view = dom.ownerDocument.defaultView ?? window
  let anchor: ScrollAnchor | null = null
  let width = container.clientWidth
  let frame = 0

  const record = (): void => {
    frame = 0
    const top = container.getBoundingClientRect().top
    const block = topVisibleBlock(dom, top)
    if (!block) {
      anchor = null
      return
    }
    const rect = block.getBoundingClientRect()
    const fraction = rect.height > 0 ? Math.min(1, Math.max(0, (top - rect.top) / rect.height)) : 0
    anchor = { block, fraction, viewTop: rect.top + fraction * rect.height - top }
  }
  const scheduleRecord = (): void => {
    if (frame === 0) {
      frame = view.requestAnimationFrame(record)
    }
  }
  // Native overflow anchoring stays off for this scroller, so re-wrapped text would keep the old pixel offset.
  const observer = new ResizeObserver(() => {
    const nextWidth = container.clientWidth
    if (nextWidth === width) {
      return
    }
    width = nextWidth
    // A hidden tab has no layout to anchor against.
    if (nextWidth === 0 || !anchor?.block.isConnected) {
      return
    }
    const top = container.getBoundingClientRect().top
    const rect = anchor.block.getBoundingClientRect()
    const anchorTop = rect.top + anchor.fraction * rect.height - top
    container.scrollTop += anchorTop - anchor.viewTop
  })

  record()
  container.addEventListener('scroll', scheduleRecord, { passive: true })
  editor.on('update', scheduleRecord)
  observer.observe(container)
  return () => {
    observer.disconnect()
    container.removeEventListener('scroll', scheduleRecord)
    editor.off('update', scheduleRecord)
    view.cancelAnimationFrame(frame)
  }
}
