import {
  getBrowserAnnotationPayloads,
  type BrowserGrabPayload,
  type BrowserPageAnnotation
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS } from '../../../../../../shared/browser/annotations/browser-annotation-viewport-bridge-contract'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { browserAnnotationMatchesPageUrl } from './browser-annotation-page-url'
import {
  ipcBrowserGuestToolsTransport,
  type BrowserGuestToolsTransport
} from '../browser-guest-tools-transport'

// Guest-rendered badges track scrolling without a renderer message per frame.
export function syncGuestAnnotationViewportBridge({
  toolTargetId,
  annotations,
  currentDocument,
  pendingPayload,
  selectedPayloads = [],
  surfaceActive,
  token,
  transport = ipcBrowserGuestToolsTransport
}: {
  toolTargetId: string
  annotations: BrowserPageAnnotation[]
  currentDocument: {
    markerIds: readonly string[]
    url: string | undefined
    filePath?: string
  }
  pendingPayload: BrowserGrabPayload | null
  selectedPayloads?: readonly BrowserGrabPayload[]
  surfaceActive: boolean
  token: string
  transport?: BrowserGuestToolsTransport
}): void {
  // Why: existing badges render in-guest for smooth scroll; only the pending dialog needs viewport messages.
  const eligibleIds = new Set(currentDocument.markerIds)
  const filePath =
    currentDocument.filePath && normalizeRuntimePathForComparison(currentDocument.filePath)
  // Keep tray numbering even when earlier notes belong to retired documents.
  const annotationMarkers = annotations.flatMap((annotation, index) => {
    if (
      // Session restore drops marker IDs, but a preview can still match the captured file.
      (!eligibleIds.has(annotation.id) &&
        (!filePath ||
          normalizeRuntimePathForComparison(annotation.payload.page.sanitizedUrl) !== filePath)) ||
      (currentDocument.url !== undefined &&
        !browserAnnotationMatchesPageUrl(annotation.payload.page.sanitizedUrl, currentDocument.url))
    ) {
      return []
    }
    const payloads = getBrowserAnnotationPayloads(annotation)
    return payloads.map((item, itemIndex) => ({
      id: payloads.length > 1 ? `${annotation.id}:${itemIndex}` : annotation.id,
      index,
      label: payloads.length > 1 ? `${index + 1}.${itemIndex + 1}` : String(index + 1),
      kind: 'annotation' as const,
      isFixed: item.target.isFixed === true,
      rectPage: item.target.rectPage,
      rectViewport: item.target.rectViewport,
      targetId: item.page.capturedAt
    }))
  })
  const selectionMarkers = selectedPayloads.map((item, index) => ({
    id: `selection:${index}:${item.page.capturedAt}`,
    index,
    label: String(index + 1),
    kind: 'selection' as const,
    isFixed: item.target.isFixed === true,
    rectPage: item.target.rectPage,
    rectViewport: item.target.rectViewport,
    targetId: item.page.capturedAt
  }))
  // One marker over the cap would reject the whole sync, pending card tracking included.
  const markers = [...selectionMarkers, ...annotationMarkers].slice(
    0,
    BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS
  )
  void transport
    .setAnnotationViewportBridge({
      browserPageId: toolTargetId,
      emitViewport: pendingPayload !== null,
      enabled: surfaceActive && (pendingPayload !== null || markers.length > 0),
      markers,
      selectionId: pendingPayload?.page.capturedAt,
      token
    })
    .catch(() => {
      // The viewport bridge is visual-only; stale markers beat breaking the surface on a destroyed guest.
    })
}
