import { useCallback, useLayoutEffect, useRef } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { translate } from '../../../i18n/mobile-i18n'
import { loadErrorLine } from '../../../components/feedback/load-error-description'
import { lostWriteText } from '../../../query/offline-refusal'
import {
  saveNewMobileDiffComment,
  unansweredNoteId,
  type NewMobileDiffComment,
  type SaveMobileDiffComments
} from './mobile-diff-comments'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import { placePickedLines } from '../diff-state/mobile-diff-line-changes'
import { buildMobileDiffIdentity } from '../diff-state/mobile-diff-review-state'
import type { ReviewSheet } from '../diff-actions/mobile-diff-review-sheets'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type {
  ReviewDiffState,
  ReviewScreenState
} from '../diff-state/mobile-diff-review-screen-model'

type Input = {
  worktreeId: string
  screenState: ReviewScreenState
  currentItem: MobileDiffReviewQueueItem | null
  /** The file as it is on the computer now. */
  readLatestDiff: () => Promise<ReviewDiffState>
  composerBody: string
  saveReviewNotes: SaveMobileDiffComments
}

/** Saves the range sheet's text as a note for the agent, where the picked lines are now; null when there is nothing to save. */
export function useMobileDiffReviewRangeNote(input: Input) {
  const { worktreeId, screenState, currentItem, readLatestDiff, composerBody, saveReviewNotes } =
    input
  // The read takes a moment, in which another note can be saved or marked sent.
  const shownRef = useRef({ screenState, saveReviewNotes })
  useLayoutEffect(() => {
    shownRef.current = { screenState, saveReviewNotes }
  }, [saveReviewNotes, screenState])
  return useCallback(
    async ({
      picked,
      noteId
    }: Extract<ReviewSheet, { kind: 'range' }>): Promise<
      { comment: DiffComment } | { error: string | null; unansweredId?: string }
    > => {
      const body = composerBody.trim()
      if (!body || !currentItem || currentItem.scope === 'commit') {
        return { error: null }
      }
      let latest: ReviewDiffState
      try {
        latest = await readLatestDiff()
      } catch (err) {
        return { error: loadErrorLine(err, translate) }
      }
      const { screenState: shown, saveReviewNotes: save } = shownRef.current
      const range = latest.kind === 'ready' ? placePickedLines(picked, latest.lines) : null
      if (shown.kind !== 'ready' || latest.kind !== 'ready' || !range) {
        // The sheet draws this read too, and says the lines are gone.
        return { error: null }
      }
      const { unstagedDiffContent } = latest
      const note: NewMobileDiffComment = {
        id: noteId,
        worktreeId,
        filePath: currentItem.filePath,
        oldPath: currentItem.oldPath,
        ...(range.startLine < range.line ? { startLine: range.startLine } : {}),
        lineNumber: range.line,
        pickedAt: picked,
        body,
        createdAt: Date.now(),
        scope: currentItem.scope,
        diffIdentity: currentItem.diffIdentity,
        unstagedDiffContentId: unstagedDiffContent && buildMobileDiffIdentity(unstagedDiffContent)
      }
      try {
        const comment = await saveNewMobileDiffComment(shown.comments, note, save)
        return comment ? { comment } : { error: null }
      } catch (err) {
        // The screen's banner sits under the open sheet, so the sheet shows why nothing was sent.
        return {
          error: lostWriteText(err) ?? loadErrorLine(err, translate),
          // A refusal is an answer, whatever became of an earlier save.
          unansweredId: (isRpcDeliveryUnknown(err) && unansweredNoteId(note)) || undefined
        }
      }
    },
    [composerBody, currentItem, readLatestDiff, worktreeId]
  )
}
