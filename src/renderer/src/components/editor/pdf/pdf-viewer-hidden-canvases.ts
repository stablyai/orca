import type { PDFViewer as PdfJsViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'

const PAGE_WIDTH_REFIT_SETTLE_MS = 150
// Release rendered page canvases shortly after a PDF tab is hidden; rapid tab flicks stay warm.
const HIDDEN_CANVAS_RELEASE_MS = 2_000

/** Watches container visibility to refit page-width on resize and release GPU canvases while hidden. */
export function attachPdfViewerViewportLifecycle(args: {
  container: HTMLDivElement
  viewer: InstanceType<typeof PdfJsViewer>
  signal: AbortSignal
  isCancelled: () => boolean
}): {
  rememberVisibleScroll: () => void
  dispose: () => void
} {
  const { container, viewer, signal, isCancelled } = args
  let lastVisibleScroll: { top: number; left: number } | null = null
  let refitTimer: ReturnType<typeof setTimeout> | null = null
  let hiddenReleaseTimer: ReturnType<typeof setTimeout> | null = null
  let canvasesReleased = false

  const rememberVisibleScroll = (): void => {
    if (container.clientWidth > 0 && container.clientHeight > 0) {
      lastVisibleScroll = { top: container.scrollTop, left: container.scrollLeft }
    }
  }
  container.addEventListener('scroll', rememberVisibleScroll, { passive: true, signal })

  const clearHiddenReleaseTimer = (): void => {
    if (hiddenReleaseTimer !== null) {
      clearTimeout(hiddenReleaseTimer)
      hiddenReleaseTimer = null
    }
  }
  const releaseHiddenCanvases = (): void => {
    hiddenReleaseTimer = null
    if (isCancelled() || container.clientWidth > 0 || container.clientHeight > 0) {
      return
    }
    for (let pageIndex = 0; pageIndex < viewer.pagesCount; pageIndex += 1) {
      const pageView = viewer.getPageView(pageIndex)
      if (!pageView || (pageView.renderingState === 0 && !pageView.canvas)) {
        continue
      }
      // Drop canvas GPU backing stores while keeping annotation/form inputs and text layer intact.
      pageView.reset({
        keepAnnotationLayer: true,
        keepAnnotationEditorLayer: true,
        keepXfaLayer: true,
        keepTextLayer: true,
        keepCanvasWrapper: false
      })
      pageView.pdfPage?.cleanup()
    }
    canvasesReleased = true
  }

  const refitPageWidth = (): void => {
    refitTimer = null
    // Why: a hidden pane measures zero wide and would fit the pages to nothing.
    if (
      container.clientWidth > 0 &&
      viewer.pagesCount > 0 &&
      viewer.currentScaleValue === 'page-width'
    ) {
      viewer.currentScaleValue = 'page-width'
    }
  }

  const fitWidthObserver = new ResizeObserver(() => {
    if (container.clientWidth === 0 && container.clientHeight === 0) {
      if (refitTimer !== null) {
        clearTimeout(refitTimer)
        refitTimer = null
      }
      if (!canvasesReleased && hiddenReleaseTimer === null) {
        hiddenReleaseTimer = setTimeout(releaseHiddenCanvases, HIDDEN_CANVAS_RELEASE_MS)
      }
      return
    }
    clearHiddenReleaseTimer()
    if (canvasesReleased) {
      canvasesReleased = false
      // Restore scroll offset if display:none reset it before triggering pdf.js to re-render visible pages.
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
    }
    // Why: each refit re-renders the visible pages, so wait for a split drag to settle.
    if (refitTimer !== null) {
      clearTimeout(refitTimer)
    }
    refitTimer = setTimeout(refitPageWidth, PAGE_WIDTH_REFIT_SETTLE_MS)
  })
  // Why: border-box ignores the scrollbar a refit can toggle, which would refit again in a loop.
  fitWidthObserver.observe(container, { box: 'border-box' })

  return {
    rememberVisibleScroll,
    dispose: () => {
      fitWidthObserver.disconnect()
      clearHiddenReleaseTimer()
      if (refitTimer !== null) {
        clearTimeout(refitTimer)
        refitTimer = null
      }
    }
  }
}
