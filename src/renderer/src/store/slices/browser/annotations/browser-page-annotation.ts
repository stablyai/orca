import {
  GRAB_BUDGET,
  type BrowserPageAnnotation
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { redactBrowserMetadata } from '../../../../../../shared/browser/browser-metadata-redaction'

function sanitizeAnnotationPayload(
  payload: BrowserPageAnnotation['payload']
): BrowserPageAnnotation['payload'] {
  return {
    ...payload,
    page: redactBrowserMetadata(payload.page),
    // Saved notes must not retain transient screenshot bytes.
    screenshot: null
  }
}

export function sanitizeBrowserPageAnnotation(
  annotation: BrowserPageAnnotation
): BrowserPageAnnotation {
  const additionalPayloads = annotation.additionalPayloads
    ?.slice(0, GRAB_BUDGET.maxSelectedElements - 1)
    .map(sanitizeAnnotationPayload)
  return {
    ...annotation,
    comment:
      annotation.comment.length > GRAB_BUDGET.annotationCommentMaxLength
        ? annotation.comment.slice(0, GRAB_BUDGET.annotationCommentMaxLength)
        : annotation.comment,
    payload: sanitizeAnnotationPayload(annotation.payload),
    ...(additionalPayloads?.length ? { additionalPayloads } : { additionalPayloads: undefined })
  }
}

export function retainBrowserAnnotationMarkerIds(
  markersByPageId: Record<string, string[]>,
  pageId: string,
  annotations: readonly BrowserPageAnnotation[],
  addedId?: string
): Record<string, string[]> {
  const existingIds = markersByPageId[pageId] ?? []
  const retainedIds = new Set(annotations.map((annotation) => annotation.id))
  const nextIds = [...new Set(addedId ? [...existingIds, addedId] : existingIds)].filter((id) =>
    retainedIds.has(id)
  )
  if (nextIds.length === existingIds.length && nextIds.every((id, i) => id === existingIds[i])) {
    return markersByPageId
  }
  const nextByPageId = { ...markersByPageId }
  if (nextIds.length > 0) {
    nextByPageId[pageId] = nextIds
  } else {
    delete nextByPageId[pageId]
  }
  return nextByPageId
}

/** Closing a browser tab discards the notes its pages hold unsent. */
export function hasUnsentBrowserNotes(
  state: {
    browserPagesByWorkspace: Record<string, readonly { id: string }[]>
    browserAnnotationsByPageId: Record<string, readonly BrowserPageAnnotation[]>
  },
  browserWorkspaceId: string
): boolean {
  return (state.browserPagesByWorkspace[browserWorkspaceId] ?? []).some(
    (page) => (state.browserAnnotationsByPageId[page.id]?.length ?? 0) > 0
  )
}
