import { useCallback } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { lostWriteText } from '../../../query/offline-refusal'
import { addMobileDiffComment } from './mobile-diff-comments'
import { saveNewNote } from './unanswered-notes'
import type { LineRange } from '../diff-state/mobile-diff-line-moves'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'

type Input = {
  worktreeId: string
  screenState: ReviewScreenState
  currentItem: MobileDiffReviewQueueItem | null
  readUnstagedDiffContentId: (() => string) | undefined
  composerBody: string
  saveReviewNotes: (comments: DiffComment[]) => Promise<void>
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
      range: LineRange
    ): Promise<{ comment: DiffComment } | { error: string | null; unanswered?: DiffComment }> => {
      const body = composerBody.trim()
      if (!body || !currentItem || screenState.kind !== 'ready' || currentItem.scope === 'commit') {
        return { error: null }
      }
      const { comment, comments } = addMobileDiffComment(screenState.comments, {
        worktreeId,
        filePath: currentItem.filePath,
        oldPath: currentItem.oldPath,
        ...(range.startLine < range.line ? { startLine: range.startLine } : {}),
        lineNumber: range.line,
        body,
        createdAt: Date.now(),
        scope: currentItem.scope,
        diffIdentity: currentItem.diffIdentity,
        unstagedDiffContentId: readUnstagedDiffContentId?.()
      })
      if (!comment) {
        return { error: null }
      }
      try {
        await saveNewNote(comment, () => saveReviewNotes(comments))
      } catch (err) {
        // The screen's banner sits under the open sheet, so the sheet shows why nothing was sent.
        const lost = lostWriteText(err)
        return lost
          ? { error: lost, unanswered: comment }
          : { error: err instanceof Error ? err.message : null }
      }
      return { comment }
    },
    [composerBody, currentItem, readUnstagedDiffContentId, saveReviewNotes, screenState, worktreeId]
  )
}
