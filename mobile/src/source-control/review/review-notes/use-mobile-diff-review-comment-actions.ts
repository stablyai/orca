import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { MobileDiffReviewState } from '#shared/file-review/diff-comment-types'
import { triggerSelection } from '../../../platform/haptics/haptics'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  newMobileDiffCommentId,
  removeMobileDiffComments,
  saveNewMobileDiffComment
} from './mobile-diff-comments'
import { updateMobileDiffComment } from './mobile-diff-comment-edit'
import { useMobileDiffReviewSave } from './use-mobile-diff-review-save'
import {
  clearMobileDiffReviewFileReviewed,
  completeMobileDiffReviewState,
  isMobileDiffReviewFileReviewed,
  markMobileDiffReviewFileReviewed
} from '../diff-state/mobile-diff-review-state'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import {
  nextReviewIndexAfterMarkReviewed,
  reviewDescriptorFromItem
} from '../diff-state/mobile-diff-review-screen-model'
import type { ReviewSheet, ReviewSheetIntents } from '../diff-actions/mobile-diff-review-sheets'
import type { MobileDiffReviewNoteDraft } from './use-mobile-diff-review-note-draft'

type ViewedOutcome = { saved: boolean; hostReviewState?: MobileDiffReviewState }

type CommentActionsInput = {
  client: RpcClient | null
  worktreeId: string
  screenState: ReviewScreenState
  currentItem: MobileDiffReviewQueueItem | null
  /** The loaded unstaged diff's content id for new notes; a note saved before the diff loads has none and goes stale only by status. */
  readUnstagedDiffContentId: (() => string) | undefined
  queue: MobileDiffReviewQueueItem[]
  filteredQueue: MobileDiffReviewQueueItem[]
  currentIndex: number
  sheet: ReviewSheet | null
  composerBody: string
  setScreenState: Dispatch<SetStateAction<ReviewScreenState>>
  selectIndex: (index: number) => void
  /** The reader's navigation count; a save that outlasts a newer pick leaves that pick alone. */
  navigationRef: { readonly current: number }
  /** GitHub's viewed mark for a PR file, or null when the file's viewed state lives on the phone. */
  remoteViewed: (item: MobileDiffReviewQueueItem, viewed: boolean) => Promise<boolean> | null
  noteDraft: Pick<
    MobileDiffReviewNoteDraft,
    'openNewNoteSheet' | 'openEditComposer' | 'clearSavedNote'
  >
  setActionError: Dispatch<SetStateAction<string | null>>
  sheets: Pick<ReviewSheetIntents, 'openSheetWhenIdle' | 'closeSheet'>
}

export function useMobileDiffReviewCommentActions(input: CommentActionsInput) {
  const {
    client,
    worktreeId,
    screenState,
    currentItem,
    readUnstagedDiffContentId,
    queue,
    filteredQueue,
    currentIndex,
    sheet,
    composerBody,
    setScreenState,
    selectIndex,
    navigationRef,
    remoteViewed,
    noteDraft,
    setActionError,
    sheets
  } = input
  const { openSheetWhenIdle, closeSheet } = sheets
  const { openNewNoteSheet, openEditComposer, clearSavedNote } = noteDraft

  const { saveReview, saveReviewNotes } = useMobileDiffReviewSave({
    client,
    worktreeId,
    screenState,
    queue,
    setScreenState,
    setActionError
  })

  const openComposer = useCallback(
    (lineNumber: number) => {
      if (currentItem) {
        openNewNoteSheet({
          kind: 'composer',
          composer: {
            mode: 'create',
            item: currentItem,
            lineNumber,
            noteId: newMobileDiffCommentId()
          }
        })
      }
    },
    [currentItem, openNewNoteSheet]
  )

  const closeComposer = useCallback(() => closeSheet('composer'), [closeSheet])

  const saveComposer = useCallback(async () => {
    if (sheet?.kind !== 'composer' || screenState.kind !== 'ready') {
      return
    }
    const { composer } = sheet
    const now = Date.now()
    if (composer.mode === 'edit') {
      const { comment, comments } = updateMobileDiffComment(screenState.comments, {
        id: composer.comment.id,
        body: composerBody,
        updatedAt: now
      })
      if (!comment) {
        return
      }
      triggerSelection()
      await saveReviewNotes(comments)
      closeSheet('composer', sheet)
      return
    }
    const item = currentItem?.key === composer.item.key ? currentItem : composer.item
    if (item.scope === 'commit') {
      return
    }
    triggerSelection()
    const saved = await saveNewMobileDiffComment(
      screenState.comments,
      {
        id: composer.noteId,
        worktreeId,
        filePath: item.filePath,
        oldPath: item.oldPath,
        lineNumber: composer.lineNumber,
        body: composerBody,
        createdAt: now,
        scope: item.scope,
        diffIdentity: item.diffIdentity,
        unstagedDiffContentId:
          item.key === currentItem?.key ? readUnstagedDiffContentId?.() : undefined
      },
      saveReviewNotes
    )
    if (saved) {
      closeSheet('composer', sheet)
      clearSavedNote(composerBody)
    }
  }, [
    clearSavedNote,
    closeSheet,
    composerBody,
    currentItem,
    readUnstagedDiffContentId,
    saveReviewNotes,
    screenState,
    sheet,
    worktreeId
  ])

  const deleteComment = useCallback(async () => {
    if (
      sheet?.kind !== 'composer' ||
      sheet.composer.mode !== 'edit' ||
      screenState.kind !== 'ready'
    ) {
      return
    }
    const nextComments = removeMobileDiffComments(
      screenState.comments,
      new Set([sheet.composer.comment.id])
    )
    triggerSelection()
    await saveReviewNotes(nextComments)
    closeSheet('composer', sheet)
  }, [closeSheet, saveReviewNotes, screenState, sheet])

  // Resolves whether the file is now viewed: on GitHub for a PR file, otherwise in the phone's review state.
  const setItemViewed = useCallback(
    async (item: MobileDiffReviewQueueItem, viewed: boolean): Promise<ViewedOutcome> => {
      const remote = remoteViewed(item, viewed)
      if (remote) {
        return { saved: await remote }
      }
      const descriptor = reviewDescriptorFromItem(item)
      if (!descriptor || screenState.kind !== 'ready') {
        return { saved: false }
      }
      triggerSelection()
      const now = Date.now()
      let nextReviewState = viewed
        ? markMobileDiffReviewFileReviewed(screenState.reviewState, descriptor, now)
        : {
            ...clearMobileDiffReviewFileReviewed(screenState.reviewState, item.key, now),
            completedAt: undefined
          }
      if (
        viewed &&
        queue.every((candidate) => candidate.key === item.key || candidate.isReviewed)
      ) {
        nextReviewState = completeMobileDiffReviewState(nextReviewState, now)
      }
      try {
        const held = await saveReview(screenState.comments, {
          key: descriptor.key,
          state: nextReviewState
        })
        return { saved: true, hostReviewState: held?.reviewState }
      } catch {
        // The failed save already rolled back and showed its error.
        return { saved: false }
      }
    },
    [queue, remoteViewed, saveReview, screenState]
  )

  const markReviewed = useCallback(async () => {
    if (!currentItem) {
      return
    }
    const navigation = navigationRef.current
    const shownReviewState = screenState.kind === 'ready' ? screenState.reviewState : undefined
    const { saved, hostReviewState } = await setItemViewed(currentItem, true)
    if (!saved || navigation !== navigationRef.current) {
      return
    }
    const nextIndex = nextReviewIndexAfterMarkReviewed({
      currentIndex,
      currentItemKey: currentItem.key,
      // Why: another phone may have cleared a mark shown here; the host's marks decide what's left.
      filteredQueue:
        hostReviewState && shownReviewState
          ? withHostViewedMarks(filteredQueue, shownReviewState, hostReviewState)
          : filteredQueue
    })
    if (nextIndex !== null) {
      selectIndex(nextIndex)
    } else {
      // Why: the save can outlast a sheet the user opened meanwhile; never stack on or close it.
      openSheetWhenIdle({ kind: 'completion' })
    }
  }, [
    currentIndex,
    currentItem,
    filteredQueue,
    navigationRef,
    openSheetWhenIdle,
    screenState,
    selectIndex,
    setItemViewed
  ])

  const toggleItemViewed = useCallback(
    async (item: MobileDiffReviewQueueItem) => {
      await setItemViewed(item, !item.isReviewed)
    },
    [setItemViewed]
  )

  return {
    clearSavedNote,
    closeComposer,
    deleteComment,
    markReviewed,
    openComposer,
    openEditComposer,
    openNewNoteSheet,
    saveReviewNotes,
    saveComposer,
    toggleItemViewed
  }
}

/** Unmarks files this screen showed as viewed that the host no longer holds as viewed. */
function withHostViewedMarks(
  queue: readonly MobileDiffReviewQueueItem[],
  shown: MobileDiffReviewState,
  host: MobileDiffReviewState
): MobileDiffReviewQueueItem[] {
  return queue.map((item) =>
    isMobileDiffReviewFileReviewed(shown.files[item.key], item.diffIdentity) &&
    !isMobileDiffReviewFileReviewed(host.files[item.key], item.diffIdentity)
      ? { ...item, isReviewed: false }
      : item
  )
}
