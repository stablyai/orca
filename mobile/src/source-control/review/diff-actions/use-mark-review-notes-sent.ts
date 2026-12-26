import { useCallback, useEffect, useRef } from 'react'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { filterRevisionsStillListed } from '../../../../../src/shared/file-review/diff-comment-mutation'
import { markMobileDiffCommentsSent } from '../review-notes/mobile-diff-comment-edit'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'

type SaveNotes = (comments: DiffComment[]) => Promise<void>

export function useMarkReviewNotesSent(screenState: ReviewScreenState, saveNotes: SaveNotes) {
  // Read notes at settlement: long launches must preserve newer notes through whole-list saves and rollback.
  const latestRef = useRef({ screenState, save: saveNotes })
  useEffect(() => {
    latestRef.current = { screenState, save: saveNotes }
  }, [saveNotes, screenState])

  return useCallback(async (comments: readonly DiffComment[]) => {
    const { screenState: current, save } = latestRef.current
    if (current.kind !== 'ready') {
      return
    }
    const delivered = filterRevisionsStillListed(comments, current.comments)
    if (delivered.length === 0) {
      return
    }
    const next = markMobileDiffCommentsSent(
      current.comments,
      new Set(delivered.map((comment) => comment.id)),
      Date.now()
    )
    // A send settling before the next render must build on this list, not drop its markers.
    const marked = { screenState: { ...current, comments: next }, save }
    latestRef.current = marked
    try {
      await save(next)
    } catch (err) {
      // A failed save may roll back without a render, so later sends must not inherit its markers.
      if (latestRef.current === marked) {
        latestRef.current = { screenState: current, save }
      }
      throw err
    }
  }, [])
}
