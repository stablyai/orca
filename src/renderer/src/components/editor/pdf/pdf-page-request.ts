import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'

export type PdfPageRequest = {
  fileId: string
  viewStateId: string
  page: number
  canApply: () => boolean
}

let pending: PdfPageRequest | null = null
const listeners = new Set<(request: PdfPageRequest) => void>()

subscribeLinkOpenRequests(() => {
  pending = null
})

export function requestPdfPage(request: PdfPageRequest): void {
  pending = request
  for (const listener of listeners) {
    listener(request)
  }
}

export function subscribePdfPageRequests(
  fileId: string,
  viewStateId: string,
  listener: (request: PdfPageRequest) => void
): () => void {
  const deliver = (request: PdfPageRequest): void => {
    if (request.fileId === fileId && request.viewStateId === viewStateId && request.canApply()) {
      listener(request)
    }
  }
  listeners.add(deliver)
  if (pending) {
    deliver(pending)
  }
  return () => {
    listeners.delete(deliver)
  }
}

export function consumePdfPageRequest(request: PdfPageRequest): void {
  if (pending === request) {
    pending = null
  }
}
