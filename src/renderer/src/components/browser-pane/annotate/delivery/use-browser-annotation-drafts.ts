import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { elementSelectionKey } from '../grab/browser-multi-selection'
import type { BrowserAnnotationDraft } from './pending-browser-annotation-card'

/** Identifies the picked element across picks, so reopening its comment card restores what was typed. */
export const browserAnnotationDraftKey = elementSelectionKey

/**
 * Unsent comment text per element, kept while the annotate mode stays on.
 * Why a ref: drafts change on every keystroke and nothing renders from the map itself.
 */
export function useBrowserAnnotationDrafts(
  modeIsOn: boolean,
  openKey: string | null,
  leftByUserRef: RefObject<boolean> | undefined
): {
  get: (key: string | null) => BrowserAnnotationDraft | undefined
  set: (key: string, draft: BrowserAnnotationDraft) => void
  remove: (key: string) => void
} {
  const draftsRef = useRef(new Map<string, BrowserAnnotationDraft>())
  const openKeyRef = useRef(openKey)

  // Leaving the mode is the point where unsent text is let go. When the page ends the mode under an open card
  // (a reload, or the element replaced), nobody left that card, so its text stays for the next pick.
  useEffect(() => {
    if (modeIsOn) {
      return
    }
    const drafts = draftsRef.current
    const cutOffKey = leftByUserRef?.current ? null : openKeyRef.current
    const cutOffDraft = cutOffKey === null ? undefined : drafts.get(cutOffKey)
    drafts.clear()
    if (cutOffKey !== null && cutOffDraft) {
      drafts.set(cutOffKey, cutOffDraft)
    }
  }, [leftByUserRef, modeIsOn])
  // After the effect above, which needs the card of the render before.
  useEffect(() => {
    openKeyRef.current = openKey
  }, [openKey])

  const get = useCallback(
    (key: string | null): BrowserAnnotationDraft | undefined =>
      key === null ? undefined : draftsRef.current.get(key),
    []
  )
  const set = useCallback((key: string, draft: BrowserAnnotationDraft): void => {
    if (draft.comment.trim()) {
      draftsRef.current.set(key, draft)
    } else {
      draftsRef.current.delete(key)
    }
  }, [])
  const remove = useCallback((key: string): void => {
    draftsRef.current.delete(key)
  }, [])
  return { get, set, remove }
}
