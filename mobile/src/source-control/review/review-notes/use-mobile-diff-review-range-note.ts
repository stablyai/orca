import { useCallback } from 'react'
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
import type { LineRange } from '../diff-state/mobile-diff-line-changes'
import type { ReviewSheet } from '../diff-actions/mobile-diff-review-sheets'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'

type Input = {
  worktreeId: string
  screenState: ReviewScreenState
  currentItem: MobileDiffReviewQueueItem | null
  readUnstagedDiffContentId: (() => string) | undefined
  composerBody: string
  saveReviewNotes: SaveMobileDiffComments
}

/** Saves the range sheet's text as a note on those lines, for the agent; null when there is nothing to save. */
export function useMobileDiffReviewRangeNote(input: Input) {
  const {
    worktreeId,
    screenState,
    currentItem,
    readUnstagedDiffContentId,
    composerBody,
    saveReviewNotes
  } = input
  return useCallback(
    async (
      range: LineRange,
      { picked, noteId }: Extract<ReviewSheet, { kind: 'range' }>
    ): Promise<{ comment: DiffComment } | { error: string | null; unansweredId?: string }> => {
      const body = composerBody.trim()
      if (!body || !currentItem || screenState.kind !== 'ready' || currentItem.scope === 'commit') {
        return { error: null }
      }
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
        unstagedDiffContentId: readUnstagedDiffContentId?.()
      }
      try {
        const comment = await saveNewMobileDiffComment(screenState.comments, note, saveReviewNotes)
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
    [composerBody, currentItem, readUnstagedDiffContentId, saveReviewNotes, screenState, worktreeId]
  )
}
