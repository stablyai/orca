import type * as pdfjsLib from 'pdfjs-dist'
import type { PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import type { PdfPageRequest } from '@/lib/editor/pdf/pdf-page-request'
import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'

export function createPdfPageNavigation(
  container: HTMLDivElement,
  viewer: InstanceType<typeof PDFViewer>,
  doc: pdfjsLib.PDFDocumentProxy,
  onApplied: () => void,
  onAbandoned: () => void
) {
  let initialized = false
  let disposed = false
  let pending: { request: PdfPageRequest; complete: () => void; loading: boolean } | null = null
  let observer: ResizeObserver | null = null
  const unsubscribe = subscribeLinkOpenRequests(() => {
    const hadRequest = pending !== null
    pending?.request.releaseClaim?.()
    pending = null
    observer?.disconnect()
    observer = null
    if (hadRequest && !disposed) {
      onAbandoned()
    }
  })

  const watchRevocation = (current: NonNullable<typeof pending>): void => {
    current.request.watchRevocation?.(() => {
      if (!disposed && pending === current) {
        current.request.releaseClaim?.()
        pending = null
        observer?.disconnect()
        observer = null
        current.complete()
        onAbandoned()
      }
    })
  }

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
      .then(async (page) => {
        if (disposed || pending !== current || !current.request.canApply()) {
          return
        }
        if (!container.clientHeight) {
          current.request.releaseClaim?.()
          watchRevocation(current)
          current.loading = false
          apply()
          return
        }
        if (current.request.claim) {
          const allowed = await current.request.claim()
          if (disposed || pending !== current || !current.request.canApply()) {
            return
          }
          if (!allowed || current.request.isClaimValid?.() === false) {
            current.request.releaseClaim?.()
            pending = null
            current.complete()
            onAbandoned()
            return
          }
        }
        const pageView = viewer.getPageView(pageNumber - 1)
        if (pageView && !pageView.pdfPage) {
          pageView.setPdfPage(page)
        }
        if (!container.clientHeight) {
          current.request.releaseClaim?.()
          watchRevocation(current)
          current.loading = false
          apply()
          return
        }
        onApplied()
        viewer.scrollPageIntoView({ pageNumber })
        viewer.update()
        current.request.finishClaim?.()
        pending = null
        current.complete()
      })
      .catch(() => {
        if (pending === current) {
          current.request.releaseClaim?.()
          pending = null
          current.complete()
          if (!disposed) {
            onAbandoned()
          }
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
      pending?.request.releaseClaim?.()
      pending = { request, complete, loading: false }
      watchRevocation(pending)
      apply()
    },
    cancel: () => {
      const current = pending
      current?.request.releaseClaim?.()
      pending = null
      observer?.disconnect()
      observer = null
      current?.complete()
    },
    dispose: () => {
      disposed = true
      if (pending?.request.suspendClaim) {
        pending.request.suspendClaim()
      } else {
        pending?.request.releaseClaim?.()
      }
      pending = null
      observer?.disconnect()
      unsubscribe()
    }
  }
}
