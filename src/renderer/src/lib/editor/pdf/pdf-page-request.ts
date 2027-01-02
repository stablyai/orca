import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'

export type PdfPageRequest = {
  fileId: string
  viewStateId: string
  page: number
  reloadNonce?: number
  watchRevocation?: (onRevoked: () => void) => void
  claim?: () => Promise<boolean>
  isClaimValid?: () => boolean
  releaseClaim?: () => void
  suspendClaim?: () => void
  finishClaim?: () => void
  canApply: () => boolean
}

let pending: PdfPageRequest | null = null
let pendingObserver: object | null = null
const listeners = new Set<(request: PdfPageRequest) => void>()

export function isPdfPageRequestReady(
  request: PdfPageRequest,
  reloadNonce: number | null
): boolean {
  return reloadNonce !== null && (request.reloadNonce ?? 0) <= reloadNonce && request.canApply()
}

export function isPdfPageRequestReadyForLiveSession(
  request: PdfPageRequest,
  reloadNonce: number | null,
  isDirty: boolean
): boolean {
  return isDirty
    ? reloadNonce !== null && request.canApply()
    : isPdfPageRequestReady(request, reloadNonce)
}

export function pdfPageSessionNonceAfterLoad(
  sessionNonce: number | null,
  completedNonce: number,
  skipped: boolean
): number | null {
  return skipped && sessionNonce !== null ? Math.max(sessionNonce, completedNonce) : sessionNonce
}

function clearPending(): void {
  const previous = pending
  pending = null
  pendingObserver = null
  previous?.releaseClaim?.()
}

subscribeLinkOpenRequests(clearPending)
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', clearPending)
}

export function requestPdfPage(request: PdfPageRequest): void {
  pending?.releaseClaim?.()
  pending = request
  pendingObserver = null
  request.watchRevocation?.(() => {
    if (pending === request) {
      pending = null
      pendingObserver = null
      request.releaseClaim?.()
    }
  })
  if (pending !== request) {
    return
  }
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

export function ownPdfPageRequest(request: PdfPageRequest, observer: object): void {
  if (pending === request) {
    pendingObserver = observer
  }
}

export function ownsPdfPageRequest(request: PdfPageRequest, observer: object): boolean {
  return pending === request && pendingObserver === observer
}

export function consumePdfPageRequest(request: PdfPageRequest): void {
  if (pending === request) {
    pending = null
    pendingObserver = null
  }
}
