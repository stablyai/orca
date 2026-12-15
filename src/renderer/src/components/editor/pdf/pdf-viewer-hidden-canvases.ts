import type { PDFViewer as PdfJsViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'

const PAGE_WIDTH_REFIT_SETTLE_MS = 150
// Base page backing-store cap (64 MiB RGBA); always expand to at least physical viewport pixels so 100%-visible pages stay full DPI.
const PDF_BASE_MAX_CANVAS_PIXELS = 16_777_216
// Drop non-visible cached pages quickly while keeping the active page live and interactive for short tab switches.
const HIDDEN_OFFSCREEN_CANVAS_RELEASE_MS = 2_000
// Drop the remaining active page canvas after a longer hidden idle (e.g. dirty PDFs that cannot be parked).
const HIDDEN_ACTIVE_CANVAS_RELEASE_MS = 20_000

export function resolvePdfMaxCanvasPixels(container: HTMLElement): number {
  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.max(window.devicePixelRatio, 1)
      : 1
  const width = Math.max(
    container.clientWidth,
    typeof window !== 'undefined' ? window.innerWidth : 0
  )
  const height = Math.max(
    container.clientHeight,
    typeof window !== 'undefined' ? window.innerHeight : 0
  )
  const viewportPhysicalPixels = Math.ceil(width * dpr) * Math.ceil(height * dpr)
  return Math.max(PDF_BASE_MAX_CANVAS_PIXELS, viewportPhysicalPixels)
}

/** Watches container visibility to refit page-width on resize and release GPU canvases in two stages while hidden. */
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
  let lastVisiblePageIndex = 0
  let refitTimer: ReturnType<typeof setTimeout> | null = null
  let offscreenReleaseTimer: ReturnType<typeof setTimeout> | null = null
  let activeReleaseTimer: ReturnType<typeof setTimeout> | null = null
  let hiddenStage: 'visible' | 'offscreen-released' | 'all-released' = 'visible'

  const rememberVisibleScroll = (): void => {
    if (container.clientWidth > 0 && container.clientHeight > 0) {
      lastVisibleScroll = { top: container.scrollTop, left: container.scrollLeft }
      if (viewer.currentPageNumber >= 1) {
        lastVisiblePageIndex = viewer.currentPageNumber - 1
      }
    }
  }
  container.addEventListener('scroll', rememberVisibleScroll, { passive: true, signal })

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

  const releasePageCanvases = (keepPageIndex: number | null): void => {
    if (isCancelled() || container.clientWidth > 0 || container.clientHeight > 0) {
      return
    }
    for (let pageIndex = 0; pageIndex < viewer.pagesCount; pageIndex += 1) {
      if (keepPageIndex !== null && pageIndex === keepPageIndex) {
        continue
      }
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
    hiddenStage = keepPageIndex === null ? 'all-released' : 'offscreen-released'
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
      if (hiddenStage === 'visible' && offscreenReleaseTimer === null) {
        offscreenReleaseTimer = setTimeout(() => {
          offscreenReleaseTimer = null
          releasePageCanvases(lastVisiblePageIndex)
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
    clearReleaseTimers()
    if (hiddenStage !== 'visible') {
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
      clearReleaseTimers()
      if (refitTimer !== null) {
        clearTimeout(refitTimer)
        refitTimer = null
      }
    }
  }
}
