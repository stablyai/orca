import { useCallback, useRef } from 'react'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'

/** A second tap must not send a note again, but a note written meanwhile still goes out. */
export function useReviewNotesInFlight() {
  const idsRef = useRef(new Set<string>())
  const claimNotes = useCallback((comments: readonly DiffComment[]) => {
    const claimed = comments.filter((comment) => !idsRef.current.has(comment.id))
    claimed.forEach((comment) => idsRef.current.add(comment.id))
    return claimed
  }, [])
  const releaseNotes = useCallback((comments: readonly DiffComment[]) => {
    comments.forEach((comment) => idsRef.current.delete(comment.id))
  }, [])
  return { claimNotes, releaseNotes }
}
