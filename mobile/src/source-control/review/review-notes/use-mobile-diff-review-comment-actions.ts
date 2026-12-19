import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type {
  DiffComment,
  MobileDiffReviewState
} from '../../../../../src/shared/file-review/diff-comment-types'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import { sessionWorktreeNotesWrite } from './mobile-review-notes-operations'
import {
  addMobileDiffComment,
  droppedAddedMobileDiffComment,
  normalizeMobileDiffComments,
  removeMobileDiffComments
} from './mobile-diff-comments'
import { updateMobileDiffComment } from './mobile-diff-comment-edit'
import {
  clearMobileDiffReviewFileReviewed,
  completeMobileDiffReviewState,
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

type CommentActionsInput = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  screenState: ReviewScreenState
  currentItem: MobileDiffReviewQueueItem | null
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
    connState,
    worktreeId,
    screenState,
    currentItem,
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

  const persistMetadata = useCallback(
    async (
      comments: readonly DiffComment[],
      base: readonly DiffComment[],
      reviewState: MobileDiffReviewState,
      reviewBase?: MobileDiffReviewState
    ) => {
      if (!client || connState !== 'connected') {
        throw new Error(translate('common.waitingForHost', 'Waiting for host…'))
      }
      const response = await sessionWorktreeNotesWrite.request(client, {
        worktree: `id:${worktreeId}`,
        diffComments: [...comments],
        diffCommentsBase: [...base],
        mobileDiffReview: reviewState,
        ...(reviewBase ? { mobileDiffReviewBase: reviewBase } : {})
      })
      const record = interpretOrThrowRefusalMessage(
        () => sessionWorktreeNotesWrite.interpret(response),
        translate(
          'session.useDiffReviewCommentActions.saveStateFailed',
          'Failed to save review state'
        )
      )
      // A readable record without a note list means the host holds no notes.
      return record === undefined ? undefined : (record.diffComments ?? [])
    },
    [client, connState, worktreeId]
  )

  const updateReadyState = useCallback(
    (updater: (state: Extract<ReviewScreenState, { kind: 'ready' }>) => ReviewScreenState) => {
      setScreenState((prev) => (prev.kind === 'ready' ? updater(prev) : prev))
    },
    [setScreenState]
  )

  // Each save sends the whole notes and viewed state, so only the newest one may roll the screen back.
  const saveSeqRef = useRef(0)
  const saveCommentsAndReviewState = useCallback(
    async (comments: DiffComment[], reviewState: MobileDiffReviewState) => {
      const previous = screenState
      const seq = ++saveSeqRef.current
      updateReadyState((state) => ({ ...state, comments, reviewState }))
      try {
        const base = previous.kind === 'ready' ? previous.comments : comments
        const reviewBase = previous.kind === 'ready' ? previous.reviewState : reviewState
        const saved = await persistMetadata(comments, base, reviewState, reviewBase)
        if (saved !== undefined) {
          const savedComments = normalizeMobileDiffComments(saved, worktreeId)
          // Why: an older host drops a note list it can't parse and still answers with its old list.
          if (droppedAddedMobileDiffComment(base, comments, savedComments)) {
            throw new Error(
              translate(
                'session.useDiffReviewCommentActions.saveStateFailed',
                'Failed to save review state'
              )
            )
          }
          // Why: the host kept notes other devices changed; show its list unless a later save moved on.
          updateReadyState((state) =>
            state.comments === comments ? { ...state, comments: savedComments } : state
          )
        }
      } catch (err) {
        // A newer save already carries this one's change; rolling back would erase that newer state.
        if (previous.kind === 'ready' && seq === saveSeqRef.current) {
          setScreenState(previous)
        }
        triggerError()
        setActionError(
          err instanceof Error
            ? err.message
            : translate('session.useDiffReviewCommentActions.saveFailed', 'Failed to save review')
        )
        throw err
      }
    },
    [persistMetadata, screenState, setActionError, setScreenState, updateReadyState, worktreeId]
  )

  const openComposer = useCallback(
    (lineNumber: number) =>
      openNewNoteSheet({ kind: 'composer', composer: { mode: 'create', lineNumber } }),
    [openNewNoteSheet]
  )

  const closeComposer = useCallback(() => closeSheet('composer'), [closeSheet])

  const saveComposer = useCallback(async () => {
    if (
      sheet?.kind !== 'composer' ||
      !currentItem ||
      screenState.kind !== 'ready' ||
      currentItem.scope === 'commit'
    ) {
      return
    }
    const { composer } = sheet
    const now = Date.now()
    const result =
      composer.mode === 'edit'
        ? updateMobileDiffComment(screenState.comments, {
            id: composer.comment.id,
            body: composerBody,
            updatedAt: now
          })
        : addMobileDiffComment(screenState.comments, {
            id: `mobile-${now}-${Math.random().toString(36).slice(2)}`,
            worktreeId,
            filePath: currentItem.filePath,
            oldPath: currentItem.oldPath,
            lineNumber: composer.lineNumber,
            body: composerBody,
            createdAt: now,
            scope: currentItem.scope,
            diffIdentity: currentItem.diffIdentity
          })
    if (!result.comment) {
      return
    }
    triggerSelection()
    await saveCommentsAndReviewState(result.comments, screenState.reviewState)
    closeSheet('composer', sheet)
    if (composer.mode === 'create') {
      clearSavedNote(composerBody)
    }
  }, [
    clearSavedNote,
    closeSheet,
    composerBody,
    currentItem,
    saveCommentsAndReviewState,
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
    await saveCommentsAndReviewState(nextComments, screenState.reviewState)
    closeSheet('composer', sheet)
  }, [closeSheet, saveCommentsAndReviewState, screenState, sheet])

  // Resolves whether the file is now viewed: on GitHub for a PR file, otherwise in the phone's review state.
  const setItemViewed = useCallback(
    async (item: MobileDiffReviewQueueItem, viewed: boolean): Promise<boolean> => {
      const remote = remoteViewed(item, viewed)
      if (remote) {
        return remote
      }
      const descriptor = reviewDescriptorFromItem(item)
      if (!descriptor || screenState.kind !== 'ready') {
        return false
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
        await saveCommentsAndReviewState(screenState.comments, nextReviewState)
        return true
      } catch {
        // The failed save already rolled back and showed its error.
        return false
      }
    },
    [queue, remoteViewed, saveCommentsAndReviewState, screenState]
  )

  const markReviewed = useCallback(async () => {
    if (!currentItem) {
      return
    }
    const navigation = navigationRef.current
    if (!(await setItemViewed(currentItem, true)) || navigation !== navigationRef.current) {
      return
    }
    const nextIndex = nextReviewIndexAfterMarkReviewed({
      currentIndex,
      currentItemKey: currentItem.key,
      filteredQueue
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
    saveCommentsAndReviewState,
    saveComposer,
    toggleItemViewed
  }
}
