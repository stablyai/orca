import { isBrowserAnnotationPageFull } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserSlice } from '../browser-slice-contract'

import {
  retainBrowserAnnotationMarkerIds,
  sanitizeBrowserPageAnnotation
} from '../annotations/browser-page-annotation'
import { omitRecordKeys } from '../../worktrees/teardown/record-key-omission'
import { linkRecordWrite } from '../../../record-transitions/keyed-record-transitions'
import type { AppStoreSet } from '../../../types'

export function createBrowserAnnotationActions(
  set: AppStoreSet
): Pick<
  BrowserSlice,
  | 'addBrowserPageAnnotation'
  | 'updateBrowserPageAnnotation'
  | 'deleteBrowserPageAnnotation'
  | 'clearBrowserPageAnnotations'
  | 'invalidateBrowserPageAnnotationGeometry'
  | 'removeDeliveredBrowserPageAnnotations'
> {
  return {
    addBrowserPageAnnotation: (annotation) =>
      set((s) => {
        const existing = s.browserAnnotationsByPageId[annotation.browserPageId] ?? []
        // A full page refuses new notes; evicting the oldest would lose feedback unseen.
        if (isBrowserAnnotationPageFull(existing.length)) {
          return s
        }
        const next = [...existing, sanitizeBrowserPageAnnotation(annotation)]
        const browserAnnotationsByPageId = linkRecordWrite(
          { ...s.browserAnnotationsByPageId, [annotation.browserPageId]: next },
          s.browserAnnotationsByPageId,
          [annotation.browserPageId]
        )
        return {
          browserAnnotationsByPageId,
          browserAnnotationMarkerIdsByPageId: retainBrowserAnnotationMarkerIds(
            s.browserAnnotationMarkerIdsByPageId,
            annotation.browserPageId,
            next,
            annotation.id
          )
        }
      }),
    updateBrowserPageAnnotation: (pageId, annotationId, patch) =>
      set((s) => {
        const existing = s.browserAnnotationsByPageId[pageId] ?? []
        const target = existing.find((annotation) => annotation.id === annotationId)
        if (!target) {
          return s
        }
        const updated = sanitizeBrowserPageAnnotation({ ...target, ...patch })
        const nextByPageId = {
          ...s.browserAnnotationsByPageId,
          [pageId]: existing.map((annotation) =>
            annotation.id === annotationId ? updated : annotation
          )
        }
        return {
          browserAnnotationsByPageId: linkRecordWrite(nextByPageId, s.browserAnnotationsByPageId, [
            pageId
          ])
        }
      }),
    deleteBrowserPageAnnotation: (pageId, annotationId) =>
      set((s) => {
        const existing = s.browserAnnotationsByPageId[pageId] ?? []
        const next = existing.filter((annotation) => annotation.id !== annotationId)
        if (next.length === existing.length) {
          return s
        }
        const nextByPageId = { ...s.browserAnnotationsByPageId }
        if (next.length > 0) {
          nextByPageId[pageId] = next
        } else {
          delete nextByPageId[pageId]
        }
        linkRecordWrite(nextByPageId, s.browserAnnotationsByPageId, [pageId])
        return {
          browserAnnotationsByPageId: nextByPageId,
          browserAnnotationMarkerIdsByPageId: retainBrowserAnnotationMarkerIds(
            s.browserAnnotationMarkerIdsByPageId,
            pageId,
            next
          )
        }
      }),
    clearBrowserPageAnnotations: (pageId) =>
      set((s) => {
        const notes = omitRecordKeys(s.browserAnnotationsByPageId, [pageId])
        const markers = omitRecordKeys(s.browserAnnotationMarkerIdsByPageId, [pageId])
        if (
          notes === s.browserAnnotationsByPageId &&
          markers === s.browserAnnotationMarkerIdsByPageId
        ) {
          return s
        }
        if (notes !== s.browserAnnotationsByPageId) {
          linkRecordWrite(notes, s.browserAnnotationsByPageId, [pageId])
        }
        return { browserAnnotationsByPageId: notes, browserAnnotationMarkerIdsByPageId: markers }
      }),
    invalidateBrowserPageAnnotationGeometry: (pageId) =>
      set((s) => {
        const markers = omitRecordKeys(s.browserAnnotationMarkerIdsByPageId, [pageId])
        return markers === s.browserAnnotationMarkerIdsByPageId
          ? s
          : { browserAnnotationMarkerIdsByPageId: markers }
      }),
    removeDeliveredBrowserPageAnnotations: (sentPageId, deliveredAnnotations) =>
      set((s) => {
        // Conversion keeps the payload object, but adding or editing a note gives it a fresh one.
        const delivered = new Set(deliveredAnnotations.map((note) => note.payload))
        const pageId = s.browserAnnotationsByPageId[sentPageId]
          ? sentPageId
          : Object.keys(s.browserAnnotationsByPageId).find((id) =>
              s.browserAnnotationsByPageId[id].some((note) => delivered.has(note.payload))
            )
        if (!pageId) {
          return s
        }
        const existing = s.browserAnnotationsByPageId[pageId]
        const remaining = existing.filter((note) => !delivered.has(note.payload))
        if (remaining.length === existing.length) {
          return s
        }
        const nextByPageId = { ...s.browserAnnotationsByPageId }
        if (remaining.length > 0) {
          nextByPageId[pageId] = remaining
        } else {
          delete nextByPageId[pageId]
        }
        linkRecordWrite(nextByPageId, s.browserAnnotationsByPageId, [pageId])
        return {
          browserAnnotationsByPageId: nextByPageId,
          browserAnnotationMarkerIdsByPageId: retainBrowserAnnotationMarkerIds(
            s.browserAnnotationMarkerIdsByPageId,
            pageId,
            remaining
          )
        }
      })
  }
}
