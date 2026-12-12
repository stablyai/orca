import type * as pdfjsLib from 'pdfjs-dist'
import {
  EventBus,
  PDFFindController,
  PDFLinkService,
  PDFViewer as PdfJsViewer
} from 'pdfjs-dist/web/pdf_viewer.mjs'
import {
  applyPdfScalePreference,
  zoomPdfViewerWithWheel,
  type PdfScalePreference
} from './pdf-scale-preference'
import {
  pdfViewPositionCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import {
  buildPdfScrollDestination,
  clampPdfViewPosition,
  createPdfViewPositionRecorder
} from './pdf-view-position'

const PAGE_WIDTH_REFIT_SETTLE_MS = 150

// Push buttons stay live: they are links, and a reset only changes this view's copy.
const FORM_FIELD_SELECTOR =
  '.textWidgetAnnotation, .choiceWidgetAnnotation, .checkBox, .radioButton'

const USER_SCROLL_INPUT_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

function watchUserScrollInput(container: HTMLElement, onInput: () => void): () => void {
  for (const type of USER_SCROLL_INPUT_EVENTS) {
    container.addEventListener(type, onInput, { passive: true })
  }
  return () => {
    for (const type of USER_SCROLL_INPUT_EVENTS) {
      container.removeEventListener(type, onInput)
    }
  }
}

export function createPdfViewerSession({
  container,
  viewerDiv,
  doc,
  scrollCacheKey,
  formsEditable,
  getScalePreference,
  scaleBounds,
  onPageChanging,
  onScaleChanging,
  onWheelZoom
}: {
  container: HTMLDivElement
  viewerDiv: HTMLDivElement
  doc: pdfjsLib.PDFDocumentProxy
  scrollCacheKey: string | null
  formsEditable: boolean
  getScalePreference: () => PdfScalePreference
  scaleBounds: { min: number; max: number }
  onPageChanging: (pageNumber: number) => void
  onScaleChanging: (scale: number) => void
  onWheelZoom: (scale: PdfScalePreference) => void
}): {
  viewer: InstanceType<typeof PdfJsViewer>
  eventBus: InstanceType<typeof EventBus>
  findController: InstanceType<typeof PDFFindController>
  goToPage: (pageNumber: number) => boolean
  dispose: () => void
} {
  let cancelled = false
  const eventBus = new EventBus()

  const linkService = new PDFLinkService({ eventBus })

  const findController = new PDFFindController({ linkService, eventBus })

  const abortController = new AbortController()
  const viewerOptions = {
    container,
    viewer: viewerDiv,
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    removePageBorders: true,
    abortSignal: abortController.signal
  }
  const viewer = new PdfJsViewer(viewerOptions)

  linkService.setViewer(viewer)

  const handleScaleChanging = (evt: { scale: number }): void => {
    if (!cancelled) {
      onScaleChanging(evt.scale)
    }
  }
  eventBus.on('scalechanging', handleScaleChanging)

  // Why: Chromium reports trackpad pinch as ctrl-wheel; unclaimed, it only scrolls the PDF.
  container.addEventListener(
    'wheel',
    (event) => {
      const preference = zoomPdfViewerWithWheel(viewer, event, scaleBounds, () => {
        const page = viewer.getPageView(viewer.currentPageNumber - 1)
        // Why: pdf.js's 'page-width' scale, given removePageBorders (no padding) and no spreads.
        return page ? (container.clientWidth / page.width) * page.scale : null
      })
      if (preference !== null) {
        onWheelZoom(preference)
      }
    },
    { passive: false, signal: abortController.signal }
  )

  // Why: each displayed document owns its scroll recorder and cache key.
  const recorder = scrollCacheKey
    ? createPdfViewPositionRecorder({
        key: scrollCacheKey,
        write: (key, position) => setWithLRU(pdfViewPositionCache, key, position)
      })
    : null

  const handleUpdateViewArea = (evt: { location?: unknown }): void => {
    recorder?.record(evt?.location)
  }

  type ScrollTarget = Parameters<InstanceType<typeof PdfJsViewer>['scrollPageIntoView']>[0]
  // Why: pages after the first keep page 1's height until pagesloaded, so reapply this then.
  let settleTarget: ScrollTarget | null = null
  let pendingPage: number | null = null
  let heightsSettled = false
  let detachInputWatcher: (() => void) | null = null
  const markUserMoved = (): void => {
    settleTarget = null
    pendingPage = null
    detachInputWatcher?.()
    recorder?.arm()
  }
  const scrollUntilSettled = (target: ScrollTarget): void => {
    settleTarget = target
    viewer.scrollPageIntoView(target)
    if (!detachInputWatcher) {
      const detach = watchUserScrollInput(container, markUserMoved)
      detachInputWatcher = (): void => {
        detachInputWatcher = null
        detach()
      }
    }
  }

  const goToPage = (pageNumber: number): boolean => {
    if (cancelled || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) {
      return false
    }
    if (pageNumber > viewer.pagesCount) {
      // Why: pdf.js has no page views until pagesinit, which takes this over the saved position.
      pendingPage = pageNumber
    } else if (heightsSettled) {
      markUserMoved()
      viewer.scrollPageIntoView({ pageNumber })
    } else {
      scrollUntilSettled({ pageNumber })
    }
    return true
  }

  const handlePageChanging = ({ pageNumber }: { pageNumber: number }): void => {
    if (!cancelled) {
      onPageChanging(pageNumber)
    }
  }

  const handlePagesInit = (): void => {
    // Why: pdf.js drops a preset scale set before its page views exist, leaving the PDF at 100%.
    applyPdfScalePreference(viewer, getScalePreference(), scaleBounds)
    if (pendingPage !== null) {
      const pageNumber = pendingPage
      pendingPage = null
      scrollUntilSettled({ pageNumber })
      return
    }
    const cached = scrollCacheKey ? pdfViewPositionCache.get(scrollCacheKey) : undefined
    const clamped = cached ? clampPdfViewPosition(cached, viewer.pagesCount) : null
    if (!clamped) {
      recorder?.arm()
      return
    }
    // Why: the recorder stays disarmed so provisional restore events keep the cached position.
    scrollUntilSettled(buildPdfScrollDestination(clamped))
  }

  let visibilityObserver: ResizeObserver | null = null
  const disconnectVisibilityObserver = (): void => {
    visibilityObserver?.disconnect()
    visibilityObserver = null
  }
  // Why: a hidden pane becoming visible fires no scroll or resize event.
  const observeVisibility = (): void => {
    if (visibilityObserver) {
      return
    }
    visibilityObserver = new ResizeObserver(() => {
      if (container.clientHeight > 0) {
        handlePagesLoaded()
      }
    })
    visibilityObserver.observe(container)
  }

  // Why: reapply the target with real page heights unless the reader already moved.
  const handlePagesLoaded = (): void => {
    // Why: a hidden viewer cannot restore; keep its recorder disarmed until visible.
    if (container.clientHeight === 0) {
      observeVisibility()
      return
    }
    disconnectVisibilityObserver()
    const target = settleTarget
    settleTarget = null
    heightsSettled = true
    detachInputWatcher?.()
    if (cancelled) {
      return
    }
    if (target) {
      viewer.scrollPageIntoView(target)
      // Why: recompute pdf.js's location so the next zoom preserves the intra-page offset.
      viewer.update()
    }
    recorder?.arm()
  }

  // Why: pdf.js computes 'page-width' once; split resizes and maximize must refit it.
  let refitTimer: ReturnType<typeof setTimeout> | null = null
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
    // Why: each refit re-renders the visible pages, so wait for a split drag to settle.
    if (refitTimer !== null) {
      clearTimeout(refitTimer)
    }
    refitTimer = setTimeout(refitPageWidth, PAGE_WIDTH_REFIT_SETTLE_MS)
  })
  // Why: border-box ignores the scrollbar a refit can toggle, which would refit again in a loop.
  fitWidthObserver.observe(container, { box: 'border-box' })

  // Why inert, not AnnotationMode.ENABLE: that mode prints a password field's value as plain text.
  const handleAnnotationLayerRendered = (evt: {
    source: { annotationLayer?: { div?: HTMLElement | null } | null }
  }): void => {
    for (const field of evt.source.annotationLayer?.div?.querySelectorAll(FORM_FIELD_SELECTOR) ??
      []) {
      field.setAttribute('inert', '')
    }
  }
  if (!formsEditable) {
    eventBus.on('annotationlayerrendered', handleAnnotationLayerRendered)
  }
  eventBus.on('pagesinit', handlePagesInit)
  eventBus.on('pagesloaded', handlePagesLoaded)
  eventBus.on('pagechanging', handlePageChanging)
  eventBus.on('updateviewarea', handleUpdateViewArea)
  // Why: finding a match moves the reader without input on the scroll container.
  eventBus.on('find', markUserMoved)

  const dispose = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    pendingPage = null
    settleTarget = null
    // Why: teardown events must not overwrite the reader's final position.
    detachInputWatcher?.()
    disconnectVisibilityObserver()
    fitWidthObserver.disconnect()
    if (refitTimer !== null) {
      clearTimeout(refitTimer)
    }
    recorder?.dispose()
    eventBus.off('annotationlayerrendered', handleAnnotationLayerRendered)
    eventBus.off('pagesinit', handlePagesInit)
    eventBus.off('pagesloaded', handlePagesLoaded)
    eventBus.off('pagechanging', handlePageChanging)
    eventBus.off('updateviewarea', handleUpdateViewArea)
    eventBus.off('find', markUserMoved)
    eventBus.off('scalechanging', handleScaleChanging)
    // Why: detach cancels renders and clears the find controller before worker destruction.
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pdf.js accepts null to detach a document, but its declaration omits null.
      viewer.setDocument(null as unknown as pdfjsLib.PDFDocumentProxy)
    } finally {
      // Why: setDocument(null) does not release pdf.js's scroll listener and ResizeObserver.
      abortController.abort()
      // Why: the default localization service owns a separate MutationObserver.
      void viewer.l10n?.destroy().catch(() => {})
    }
  }
  try {
    viewer.setDocument(doc)
    linkService.setDocument(doc)
    findController.setDocument(doc)
    applyPdfScalePreference(viewer, getScalePreference(), scaleBounds)
  } catch (error) {
    dispose()
    throw error
  }
  return { viewer, eventBus, findController, goToPage, dispose }
}
