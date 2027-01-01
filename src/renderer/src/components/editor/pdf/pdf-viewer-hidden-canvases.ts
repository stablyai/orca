import { type EventBus, PDFViewer as PdfJsViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'

const VIEWPORT_RESIZE_SETTLE_MS = 150
// Drop non-visible cached pages quickly while keeping the visible pages live and interactive for short tab switches.
const HIDDEN_OFFSCREEN_CANVAS_RELEASE_MS = 2_000
// Drop the remaining visible page canvases after a longer hidden idle (e.g. dirty PDFs that cannot be parked).
const HIDDEN_ACTIVE_CANVAS_RELEASE_MS = 20_000

// PDF.js computes a fresh one-based ID set before dispatching updateviewarea.
export class CanvasTrackingPdfViewer extends PdfJsViewer {
  visiblePageIds: ReadonlySet<number> = new Set([1])

  override _getVisiblePages(): object {
    const visible = super._getVisiblePages()
    if ('ids' in visible && visible.ids instanceof Set && visible.ids.size > 0) {
      this.visiblePageIds = visible.ids
    }
    return visible
  }
}

/** Watches container size to refit/redraw on resize and release hidden GPU canvases in two stages. */
export function attachPdfViewerViewportLifecycle(args: {
  container: HTMLDivElement
  viewer: CanvasTrackingPdfViewer
  eventBus: InstanceType<typeof EventBus>
  signal: AbortSignal
  isCancelled: () => boolean
}): {
  rememberVisibleScroll: () => void
  dispose: () => void
} {
  const { container, viewer, eventBus, signal, isCancelled } = args
  const readVisibleSize = (): { width: number; height: number } | null => {
    const width = container.clientWidth
    const height = container.clientHeight
    return width > 0 && height > 0 ? { width, height } : null
  }
  let lastVisibleScroll: { top: number; left: number } | null = null
  let lastVisibleSize = readVisibleSize()
  let awaitingViewUpdate = false
  const renderedCanvases = new WeakMap<object, WeakRef<HTMLCanvasElement>>()
  let resizeTimer: ReturnType<typeof setTimeout> | null = null
  let offscreenReleaseTimer: ReturnType<typeof setTimeout> | null = null
  let activeReleaseTimer: ReturnType<typeof setTimeout> | null = null
  let hiddenStage: 'visible' | 'offscreen-released' | 'all-released' = 'visible'

  const rememberVisibleScroll = (): void => {
    lastVisibleScroll = { top: container.scrollTop, left: container.scrollLeft }
    awaitingViewUpdate = false
    const size = resizeTimer === null ? readVisibleSize() : null
    if (size) {
      lastVisibleSize = size
    }
  }

  const handleScroll = (): void => {
    if (container.clientWidth > 0 && container.clientHeight > 0) {
      const top = container.scrollTop
      const left = container.scrollLeft
      if (lastVisibleScroll?.top !== top || lastVisibleScroll.left !== left) {
        lastVisibleScroll = { top, left }
        awaitingViewUpdate = true
      }
    }
  }
  container.addEventListener('scroll', handleScroll, { passive: true, signal })

  const clearReleaseTimers = (): void => {
    if (offscreenReleaseTimer !== null) {
      clearTimeout(offscreenReleaseTimer)
      offscreenReleaseTimer = null
    }
    if (activeReleaseTimer !== null) {
      clearTimeout(activeReleaseTimer)
      activeReleaseTimer = null
    }
  }

  const resetPageCanvas = (pageIndex: number): void => {
    const pageView = viewer.getPageView(pageIndex)
    const previous = renderedCanvases.get(pageView)?.deref()
    if (!pageView || (pageView.renderingState === 0 && !pageView.canvas && !previous?.width)) {
      return
    }
    // Drop canvas GPU backing stores while keeping annotation/form inputs and text layer intact.
    pageView.reset({
      keepAnnotationLayer: true,
      keepAnnotationEditorLayer: true,
      keepXfaLayer: true,
      keepTextLayer: true,
      keepCanvasWrapper: false
    })
    // Cancelling a redraw detaches the old canvas but PDF.js still holds it in #showCanvas.
    renderedCanvases.delete(pageView)
    if (previous && (previous.width || previous.height)) {
      previous.width = previous.height = 0
    }
    pageView.pdfPage?.cleanup()
  }

  const releasePageCanvases = (keepPages: ReadonlySet<number> | null): void => {
    if (isCancelled() || container.clientWidth > 0 || container.clientHeight > 0) {
      return
    }
    for (let pageIndex = 0; pageIndex < viewer.pagesCount; pageIndex += 1) {
      if (keepPages?.has(pageIndex + 1)) {
        continue
      }
      resetPageCanvas(pageIndex)
    }
    hiddenStage = keepPages === null ? 'all-released' : 'offscreen-released'
  }

  const isDisallowedHiddenPage = (pageIndex: number): boolean =>
    hiddenStage === 'all-released' ||
    (hiddenStage === 'offscreen-released' && !viewer.visiblePageIds.has(pageIndex + 1))

  const parseEventPageIndex = (evt: { pageNumber?: number }): number | null => {
    if (
      typeof evt.pageNumber !== 'number' ||
      !Number.isInteger(evt.pageNumber) ||
      evt.pageNumber < 1
    ) {
      return null
    }
    return evt.pageNumber - 1
  }

  // Gate late async getPage -> draw() starts while hidden so paused lower-priority renders cannot retain canvases.
  const handlePageRender = (evt: { pageNumber?: number }): void => {
    if (isCancelled() || container.clientWidth > 0 || container.clientHeight > 0) {
      return
    }
    const pageIndex = parseEventPageIndex(evt)
    if (pageIndex === null || !isDisallowedHiddenPage(pageIndex)) {
      return
    }
    resetPageCanvas(pageIndex)
    queueMicrotask(() => {
      if (
        !isCancelled() &&
        container.clientWidth === 0 &&
        container.clientHeight === 0 &&
        isDisallowedHiddenPage(pageIndex)
      ) {
        resetPageCanvas(pageIndex)
      }
    })
  }

  // Completion backstop for late async draws that finish while the viewer is already hidden.
  const handlePageRendered = (evt: {
    pageNumber?: number
    source?: { canvas?: HTMLCanvasElement | null }
    cssTransform?: boolean
  }): void => {
    if (isCancelled()) {
      return
    }
    if (!evt.cssTransform && evt.source?.canvas) {
      renderedCanvases.set(evt.source, new WeakRef(evt.source.canvas))
    }
    if (container.clientWidth > 0 && container.clientHeight > 0) {
      handleScroll()
      return
    }
    const pageIndex = parseEventPageIndex(evt)
    if (pageIndex !== null && isDisallowedHiddenPage(pageIndex)) {
      resetPageCanvas(pageIndex)
    }
  }
  eventBus.on('pagerender', handlePageRender)
  eventBus.on('pagerendered', handlePageRendered)

  const clearResizeTimer = (): void => {
    if (resizeTimer !== null) {
      clearTimeout(resizeTimer)
      resizeTimer = null
    }
  }

  const applyViewportResize = (): void => {
    resizeTimer = null
    if (isCancelled()) {
      return
    }
    const size = readVisibleSize()
    // Why: a hidden or collapsed pane measures zero and would fit pages to nothing.
    if (!size) {
      return
    }
    if (lastVisibleSize?.width === size.width && lastVisibleSize.height === size.height) {
      return
    }
    lastVisibleSize = size
    if (viewer.pagesCount === 0) {
      return
    }
    if (viewer.currentScaleValue === 'page-width') {
      viewer.currentScaleValue = 'page-width'
    }
    // Why: pdf.js's ResizeObserver only tracks metrics; update() redraws zoomed detail tiles.
    viewer.update()
  }

  const viewportObserver = new ResizeObserver(() => {
    if (isCancelled()) {
      return
    }
    const width = container.clientWidth
    const height = container.clientHeight
    if (width === 0 && height === 0) {
      clearResizeTimer()
      if (hiddenStage === 'visible' && offscreenReleaseTimer === null) {
        offscreenReleaseTimer = setTimeout(() => {
          offscreenReleaseTimer = null
          // A hide can beat PDF.js's scroll frame. Don't discard potentially visible pages then.
          if (!awaitingViewUpdate) {
            releasePageCanvases(viewer.visiblePageIds)
          }
        }, HIDDEN_OFFSCREEN_CANVAS_RELEASE_MS)
      }
      if (hiddenStage !== 'all-released' && activeReleaseTimer === null) {
        activeReleaseTimer = setTimeout(() => {
          activeReleaseTimer = null
          releasePageCanvases(null)
        }, HIDDEN_ACTIVE_CANVAS_RELEASE_MS)
      }
      return
    }
    if (width <= 0 || height <= 0) {
      clearResizeTimer()
      return
    }
    const hiddenBeforeUpdate = activeReleaseTimer !== null && awaitingViewUpdate
    clearReleaseTimers()
    if (hiddenStage !== 'visible' || hiddenBeforeUpdate) {
      const previousSize = lastVisibleSize
      hiddenStage = 'visible'
      // Restore scroll offset if display:none reset it before triggering pdf.js to re-render missing pages.
      if (
        lastVisibleScroll &&
        container.scrollTop === 0 &&
        container.scrollLeft === 0 &&
        (lastVisibleScroll.top > 0 || lastVisibleScroll.left > 0)
      ) {
        container.scrollTop = lastVisibleScroll.top
        container.scrollLeft = lastVisibleScroll.left
      }
      viewer.update()
      if (viewer.currentScaleValue !== 'page-width' || previousSize?.width === width) {
        lastVisibleSize = readVisibleSize()
        clearResizeTimer()
        return
      }
      lastVisibleSize = previousSize
    }
    if (lastVisibleSize?.width === width && lastVisibleSize.height === height) {
      clearResizeTimer()
      return
    }
    // Why: each resize redraws visible pages or detail tiles, so wait for a split drag to settle.
    clearResizeTimer()
    resizeTimer = setTimeout(applyViewportResize, VIEWPORT_RESIZE_SETTLE_MS)
  })
  // Why: border-box ignores the scrollbar a refit can toggle, which would refit again in a loop.
  viewportObserver.observe(container, { box: 'border-box' })

  return {
    rememberVisibleScroll,
    dispose: () => {
      eventBus.off('pagerender', handlePageRender)
      eventBus.off('pagerendered', handlePageRendered)
      viewportObserver.disconnect()
      clearReleaseTimers()
      clearResizeTimer()
    }
  }
}
