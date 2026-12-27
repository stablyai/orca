import type * as pdfjsLib from 'pdfjs-dist'
import {
  EventBus,
  PDFFindController,
  PDFLinkService,
  type PDFViewer as PdfJsViewer
} from 'pdfjs-dist/web/pdf_viewer.mjs'
import {
  applyPdfScalePreference,
  type PdfScalePreference
} from '@/lib/editor/view-state/pdf-scale-preference'
import {
  type EditorTabViewStateOwner,
  pdfViewPositionCache
} from '@/lib/editor/view-state/editor-view-state-cache'
import {
  buildPdfScrollDestination,
  clampPdfViewPosition,
  createCachedPdfViewPositionRecorder
} from './pdf-view-position'
import {
  attachPdfViewerViewportLifecycle,
  CanvasTrackingPdfViewer
} from './pdf-viewer-hidden-canvases'
import type { PdfPageRequest } from '@/lib/editor/pdf/pdf-page-request'
import { createPdfPageNavigation } from './pdf-page-navigation'
import { watchUserScrollInput } from './pdf-viewer-session-input'
import { attachPdfWheelZoom } from './pdf-viewer-wheel-zoom'
import { handleAnnotationLayerRendered } from './pdf-viewer-session-annotations'
import { observePdfLinkNavigation } from './pdf-link-navigation'

export function createPdfViewerSession({
  container,
  viewerDiv,
  doc,
  scrollCacheKey,
  viewStateOwner,
  formsEditable,
  getScalePreference,
  scaleBounds,
  onScaleChanging,
  onWheelZoom,
  onUserNavigation,
  onLinkNavigation
}: {
  container: HTMLDivElement
  viewerDiv: HTMLDivElement
  doc: pdfjsLib.PDFDocumentProxy
  scrollCacheKey: string | null
  viewStateOwner?: EditorTabViewStateOwner
  formsEditable: boolean
  getScalePreference: () => PdfScalePreference
  scaleBounds: { min: number; max: number }
  onScaleChanging: (scale: number) => void
  onWheelZoom: (scale: PdfScalePreference) => void
  onUserNavigation?: () => void
  onLinkNavigation?: () => void
}): {
  viewer: InstanceType<typeof PdfJsViewer>
  eventBus: InstanceType<typeof EventBus>
  findController: InstanceType<typeof PDFFindController>
  requestPage: (request: PdfPageRequest, onApplied: () => void) => void
  stopFind: () => void
  dispose: () => void
} {
  let cancelled = false
  const eventBus = new EventBus()

  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: 2,
    externalLinkRel: 'noopener noreferrer nofollow'
  })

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
  const viewer = new CanvasTrackingPdfViewer(viewerOptions)

  linkService.setViewer(viewer)

  const handleScaleChanging = (evt: { scale: number }): void => {
    if (!cancelled) {
      onScaleChanging(evt.scale)
    }
  }
  eventBus.on('scalechanging', handleScaleChanging)

  attachPdfWheelZoom(container, viewer, scaleBounds, onWheelZoom, abortController.signal)

  // Why: each displayed document owns its scroll recorder and cache key.
  const recorder = createCachedPdfViewPositionRecorder(scrollCacheKey, viewStateOwner)

  const viewportLifecycle = attachPdfViewerViewportLifecycle({
    container,
    viewer,
    eventBus,
    signal: abortController.signal,
    isCancelled: () => cancelled
  })

  const handleUpdateViewArea = (evt: { location?: unknown }): void => {
    if (container.clientWidth === 0 || container.clientHeight === 0) {
      return
    }
    viewportLifecycle.rememberVisibleScroll()
    recorder?.record(evt?.location)
  }

  let restored: ReturnType<typeof buildPdfScrollDestination> | null = null
  let userMoved = false
  let pagesInitialized = false
  let pagesLoaded = false
  let restoreSettled = false
  let restoreGeneration = 0
  let detachInputWatcher: (() => void) | null = null
  const settleRestore = (): void => {
    restoreGeneration += 1
    restoreSettled = true
    detachInputWatcher?.()
    recorder?.arm()
  }
  const markUserMoved = (): void => {
    onUserNavigation?.()
    userMoved = true
    restoreSettled = true
    restoreGeneration += 1
    pageNavigation.cancel()
    detachInputWatcher?.()
    recorder?.arm()
  }

  const handleLinkNavigation = (): void => {
    markUserMoved()
    onLinkNavigation?.()
  }
  observePdfLinkNavigation(linkService, handleLinkNavigation, () => !cancelled)

  const ensureInputWatcher = (): void => {
    if (!detachInputWatcher) {
      const detach = watchUserScrollInput(container, markUserMoved, () => {
        if (!pageNavigation.hasRequest() && !restoreSettled) {
          userMoved = true
          settleRestore()
        }
      })
      detachInputWatcher = (): void => {
        detachInputWatcher = null
        detach()
      }
    }
  }

  const beginRestore = (): void => {
    if (!pagesInitialized || cancelled || pageNavigation.hasRequest() || userMoved) {
      return
    }
    const cached = scrollCacheKey ? pdfViewPositionCache.get(scrollCacheKey) : undefined
    const clamped = cached ? clampPdfViewPosition(cached, viewer.pagesCount) : null
    if (!clamped) {
      restoreSettled = true
      recorder?.arm()
      return
    }
    restored = buildPdfScrollDestination(clamped)
    viewer.scrollPageIntoView(restored)
    // Why: provisional restore events must not overwrite the cached position.
    ensureInputWatcher()
  }

  const handlePagesInit = (): void => {
    // Why: pdf.js drops a preset scale set before its page views exist, leaving the PDF at 100%.
    applyPdfScalePreference(viewer, getScalePreference(), scaleBounds)
    pagesInitialized = true
    pageNavigation.initialize()
    beginRestore()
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

  const finishRestore = (
    destination: ReturnType<typeof buildPdfScrollDestination> | null
  ): void => {
    detachInputWatcher?.()
    if (cancelled) {
      return
    }
    restoreSettled = true
    if (destination && !userMoved) {
      viewer.scrollPageIntoView(destination)
      // Why: recompute pdf.js's location so the next zoom preserves the intra-page offset.
      viewer.update()
    }
    recorder?.arm()
  }

  // Why: restore again with real page heights unless the reader already moved.
  const handlePagesLoaded = (): void => {
    pagesLoaded = true
    // Why: a hidden viewer cannot restore; keep its recorder disarmed until visible.
    if (container.clientHeight === 0) {
      observeVisibility()
      return
    }
    disconnectVisibilityObserver()
    if (pageNavigation.hasRequest()) {
      return
    }
    const destination = restored
    restored = null
    const generation = restoreGeneration
    if (cancelled || !destination || userMoved) {
      finishRestore(null)
      return
    }
    const targetPageView = viewer.getPageView(destination.pageNumber - 1)
    // Why: with disableAutoFetch, pagesloaded fires before pages > 1 have real dimensions; load the target page first.
    if (targetPageView && !targetPageView.pdfPage) {
      void doc
        .getPage(destination.pageNumber)
        .then((pdfPage) => {
          if (cancelled || userMoved || generation !== restoreGeneration) {
            return
          }
          if (!targetPageView.pdfPage) {
            targetPageView.setPdfPage(pdfPage)
          }
          if (container.clientHeight === 0) {
            restored = destination
            observeVisibility()
            return
          }
          finishRestore(destination)
        })
        .catch(() => {
          if (!cancelled && !userMoved && generation === restoreGeneration) {
            finishRestore(destination)
          }
        })
      return
    }
    finishRestore(destination)
  }

  const pageNavigation = createPdfPageNavigation(container, viewer, doc, settleRestore, () => {
    restoreGeneration += 1
    if (restoreSettled) {
      finishRestore(null)
    } else {
      beginRestore()
    }
    if (pagesLoaded) {
      handlePagesLoaded()
    }
  })

  const requestPage = (request: PdfPageRequest, onApplied: () => void): void => {
    restoreGeneration += 1
    restored = null
    userMoved = false
    ensureInputWatcher()
    pageNavigation.request(request, onApplied)
  }

  const handleFind = (evt: { query: string }): void => {
    if (evt.query) {
      markUserMoved()
    }
  }

  // Why: a running search would scroll away later, and `findbarclose` alone misses one waiting for page 1's text.
  const stopFind = (): void => {
    if (findController.state) {
      eventBus.dispatch('find', { source: null, type: 'again', query: '' })
      eventBus.dispatch('findbarclose', { source: null })
    }
  }

  if (!formsEditable) {
    eventBus.on('annotationlayerrendered', handleAnnotationLayerRendered)
  }
  eventBus.on('pagesinit', handlePagesInit)
  eventBus.on('pagesloaded', handlePagesLoaded)
  eventBus.on('updateviewarea', handleUpdateViewArea)
  // Why: finding a match moves the reader without input on the scroll container.
  eventBus.on('find', handleFind)

  const dispose = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    // Why: teardown events must not overwrite the reader's final position.
    detachInputWatcher?.()
    disconnectVisibilityObserver()
    pageNavigation.dispose()
    viewportLifecycle.dispose()
    recorder?.dispose()
    eventBus.off('annotationlayerrendered', handleAnnotationLayerRendered)
    eventBus.off('pagesinit', handlePagesInit)
    eventBus.off('pagesloaded', handlePagesLoaded)
    eventBus.off('updateviewarea', handleUpdateViewArea)
    eventBus.off('find', handleFind)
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
    // PDFViewer sets up the find controller. An extra setDocument would reset queued searches.
    viewer.setDocument(doc)
    linkService.setDocument(doc)
    applyPdfScalePreference(viewer, getScalePreference(), scaleBounds)
  } catch (error) {
    dispose()
    throw error
  }
  return { viewer, eventBus, findController, requestPage, stopFind, dispose }
}
