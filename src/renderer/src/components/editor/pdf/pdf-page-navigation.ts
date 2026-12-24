import type * as pdfjsLib from 'pdfjs-dist'
import type { PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import type { PdfPageRequest } from './pdf-page-request'
import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'

export function createPdfPageNavigation(
  container: HTMLDivElement,
  viewer: InstanceType<typeof PDFViewer>,
  doc: pdfjsLib.PDFDocumentProxy,
  onApplied: () => void
) {
  let initialized = false
  let disposed = false
  let pending: { request: PdfPageRequest; complete: () => void; loading: boolean } | null = null
  let observer: ResizeObserver | null = null
  const unsubscribe = subscribeLinkOpenRequests(() => {
    pending = null
    observer?.disconnect()
    observer = null
  })

  const apply = (): void => {
    const current = pending
    if (!current || current.loading || !initialized || disposed || !current.request.canApply()) {
      return
    }
    if (!container.clientHeight) {
      observer ??= new ResizeObserver(apply)
      observer.observe(container)
      return
    }
    observer?.disconnect()
    observer = null
    const pageNumber = Math.min(current.request.page, viewer.pagesCount)
    if (pageNumber < 1) {
      return
    }
    current.loading = true
    void doc
      .getPage(pageNumber)
      .then((page) => {
        if (disposed || pending !== current || !current.request.canApply()) {
          return
        }
        const pageView = viewer.getPageView(pageNumber - 1)
        if (pageView && !pageView.pdfPage) {
          pageView.setPdfPage(page)
        }
        if (!container.clientHeight) {
          current.loading = false
          apply()
          return
        }
        onApplied()
        viewer.scrollPageIntoView({ pageNumber })
        viewer.update()
        pending = null
        current.complete()
      })
      .catch(() => {
        if (pending === current) {
          pending = null
        }
      })
  }
  return {
    initialize: () => {
      initialized = true
      apply()
    },
    hasRequest: () => Boolean(pending?.request.canApply()),
    request: (request: PdfPageRequest, complete: () => void) => {
      pending = { request, complete, loading: false }
      apply()
    },
    dispose: () => {
      disposed = true
      observer?.disconnect()
      unsubscribe()
    }
  }
}
