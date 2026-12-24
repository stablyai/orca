import { consumePdfPageRequest, type PdfPageRequest } from './pdf-page-request'
import { watchUserScrollInput } from './pdf-viewer-session-input'
import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'

export function createPendingPdfPageRequest(
  original: PdfPageRequest,
  container: HTMLElement,
  onComplete: (request: PdfPageRequest) => void
) {
  let active = true
  const request: PdfPageRequest = { ...original, canApply: () => active && original.canApply() }
  const detach = (): void => {
    active = false
    unwatch()
    unsubscribe()
  }
  const complete = (): void => {
    if (!active) {
      return
    }
    detach()
    consumePdfPageRequest(original)
    onComplete(request)
  }
  const unwatch = watchUserScrollInput(container, complete)
  const unsubscribe = subscribeLinkOpenRequests(() => {
    detach()
    onComplete(request)
  })
  return { request, complete, detach }
}
