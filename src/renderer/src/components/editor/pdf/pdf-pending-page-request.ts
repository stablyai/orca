import {
  consumePdfPageRequest,
  ownPdfPageRequest,
  ownsPdfPageRequest,
  type PdfPageRequest
} from '@/lib/editor/pdf/pdf-page-request'
import { watchUserScrollInput } from './pdf-viewer-session-input'
import { subscribeLinkOpenRequests } from '@/lib/links/link-open-request'

export function createPendingPdfPageRequest(
  original: PdfPageRequest,
  container: HTMLElement,
  onComplete: (request: PdfPageRequest) => void
) {
  let active = true
  const observer = {}
  ownPdfPageRequest(original, observer)
  const owns = (): boolean => ownsPdfPageRequest(original, observer)
  const request: PdfPageRequest = {
    ...original,
    canApply: () => active && owns() && original.canApply(),
    ...(original.watchRevocation
      ? {
          watchRevocation: (callback: () => void) => {
            if (owns()) {
              original.watchRevocation?.(callback)
            }
          }
        }
      : {}),
    ...(original.claim
      ? {
          claim: () =>
            owns() ? (original.claim?.() ?? Promise.resolve(false)) : Promise.resolve(false)
        }
      : {}),
    ...(original.releaseClaim
      ? {
          releaseClaim: () => {
            if (owns()) {
              original.releaseClaim?.()
            }
          }
        }
      : {}),
    ...(original.releaseClaim && original.watchRevocation
      ? {
          suspendClaim: () => {
            if (active && owns()) {
              original.releaseClaim?.()
              original.watchRevocation?.(complete)
            }
          }
        }
      : {}),
    ...(original.finishClaim
      ? {
          finishClaim: () => {
            if (owns()) {
              original.finishClaim?.()
            }
          }
        }
      : {})
  }
  const detach = (retainPending = true): void => {
    if (!active) {
      return
    }
    active = false
    if (owns()) {
      original.releaseClaim?.()
      if (retainPending) {
        original.watchRevocation?.(() => {
          if (owns()) {
            consumePdfPageRequest(original)
            original.releaseClaim?.()
          }
        })
      }
    }
    unwatch()
    unsubscribe()
  }
  const complete = (): void => {
    if (!active || !owns()) {
      return
    }
    detach(false)
    consumePdfPageRequest(original)
    onComplete(request)
  }
  const unwatch = watchUserScrollInput(container, complete)
  const unsubscribe = subscribeLinkOpenRequests(() => {
    detach(false)
    onComplete(request)
  })
  request.watchRevocation?.(complete)
  return { request, complete, detach }
}
