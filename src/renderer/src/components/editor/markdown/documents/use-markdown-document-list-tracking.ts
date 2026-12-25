import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import { getMarkdownDocumentRelativePaths } from './markdown-document-list-request'

export type MarkdownDocumentListTracking = {
  requestRef: RefObject<number>
  /** Only the latest listing, once settled, proves membership: an in-flight one may predate a delete. */
  settledListingRef: RefObject<{
    requestId: number
    documents: readonly MarkdownDocument[]
  } | null>
  /** The list that links and suggestions draw on now. */
  shownListRef: RefObject<readonly MarkdownDocument[]>
  /** Set when a watch event was skipped; the next listing to start clears it. */
  relistOverdueRef: RefObject<boolean>
  /** Whether the settled list holds this root-relative path; false while a listing is in flight. */
  isListed: (relativePath: string) => boolean
  ownsList: (documents: readonly MarkdownDocument[]) => boolean
}

export function useMarkdownDocumentListTracking(
  markdownDocuments: readonly MarkdownDocument[]
): MarkdownDocumentListTracking {
  const requestRef = useRef(0)
  const relistOverdueRef = useRef(false)
  const settledListingRef: MarkdownDocumentListTracking['settledListingRef'] = useRef(null)
  const shownListRef = useRef(markdownDocuments)
  useLayoutEffect(() => {
    shownListRef.current = markdownDocuments
  }, [markdownDocuments])

  const isListed = useCallback((relativePath: string): boolean => {
    const listing = settledListingRef.current
    return (
      listing?.requestId === requestRef.current &&
      getMarkdownDocumentRelativePaths(listing.documents).has(relativePath)
    )
  }, [])
  // A published list can be used while it renders, before shownListRef holds it.
  const ownsList = useCallback(
    (documents: readonly MarkdownDocument[]): boolean =>
      documents === shownListRef.current || documents === settledListingRef.current?.documents,
    []
  )

  return { requestRef, settledListingRef, shownListRef, relistOverdueRef, isListed, ownsList }
}
