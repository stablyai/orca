import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { elementSelectionKey } from '../grab/browser-multi-selection'
import type { BrowserAnnotationDraft } from './pending-browser-annotation-card'

/** Identifies the picked element across picks, so reopening its comment card restores what was typed. */
export const browserAnnotationDraftKey = elementSelectionKey

/**
 * Unsent comment text per element, kept while the annotate mode stays on and across a reload under an open card.
 * Why a ref: drafts change on every keystroke and nothing renders from the map itself.
 */
export function useBrowserAnnotationDrafts(
  modeIsOn: boolean,
  openKey: string | null,
  documentUrl: string | undefined,
  leftByUserRef: RefObject<boolean> | undefined
): {
  get: (key: string | null) => BrowserAnnotationDraft | undefined
  set: (key: string, draft: BrowserAnnotationDraft) => void
  remove: (key: string) => void
} {
  const draftsRef = useRef(new Map<string, BrowserAnnotationDraft>())
  const documentUrlRef = useRef(documentUrl)
  const openCardRef = useRef({ key: openKey, documentUrl })

  // Leaving the mode is the point where unsent text is let go. When the page ends the mode under an open card
  // (a reload, or the element replaced), nobody left it, so the text stays for the next pick on that same page.
  // Why compare URLs: the draft key has no query or hash, so `#/orders/1` and `#/orders/2` would share the text.
  // While the mode is on, a hash change alone (scroll-spy) drops nothing.
  useEffect(() => {
    const card = openCardRef.current
    const pageChanged = card.documentUrl !== documentUrl
    const documentChanged = card.documentUrl?.split('#')[0] !== documentUrl?.split('#')[0]
    const cardClosed = card.key === null
    if (
      modeIsOn ? cardClosed && documentChanged : cardClosed || pageChanged || leftByUserRef?.current
    ) {
      draftsRef.current.clear()
    } else if (!modeIsOn) {
      // Closed cards may belong to an earlier hash route.
      for (const key of draftsRef.current.keys()) {
        if (key !== card.key) {
          draftsRef.current.delete(key)
        }
      }
    }
  }, [documentUrl, leftByUserRef, modeIsOn])
  useEffect(() => {
    documentUrlRef.current = documentUrl
  }, [documentUrl])
  // After the effects above: the first needs the card of the render before.
  useEffect(() => {
    openCardRef.current = { key: openKey, documentUrl: documentUrlRef.current }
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
