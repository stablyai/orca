import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type { DiffComment, MobileDiffReviewState } from '#shared/file-review/diff-comment-types'
import { triggerError } from '../../../platform/haptics/haptics'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { persistMobileDiffReview, type ViewedWrite } from './mobile-review-notes-operations'
import {
  droppedAddedMobileDiffComment,
  normalizeMobileDiffComments,
  type SaveMobileDiffComments
} from './mobile-diff-comments'
import {
  mergeMobileDiffReviewState,
  normalizeMobileDiffReviewState
} from '../diff-state/mobile-diff-review-state'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import {
  reviewDescriptorFromItem,
  type ReviewScreenState
} from '../diff-state/mobile-diff-review-screen-model'
import { lostWriteText, offlineRefusal } from '../../../query/offline-refusal'

type ReviewSaveInput = {
  client: RpcClient | null
  worktreeId: string
  screenState: ReviewScreenState
  queue: readonly MobileDiffReviewQueueItem[]
  setScreenState: Dispatch<SetStateAction<ReviewScreenState>>
  setActionError: Dispatch<SetStateAction<string | null>>
}

/** Optimistic note and Viewed saves that settle to the host's merged reply or roll back. */
export function useMobileDiffReviewSave(input: ReviewSaveInput) {
  const { client, worktreeId, screenState, queue, setScreenState, setActionError } = input

  const updateReadyState = useCallback(
    (updater: (state: Extract<ReviewScreenState, { kind: 'ready' }>) => ReviewScreenState) => {
      setScreenState((prev) => (prev.kind === 'ready' ? updater(prev) : prev))
    },
    [setScreenState]
  )

  const saveSeqRef = useRef(0)
  /** Saves notes, plus a Viewed change when given; resolves with what the host holds then. */
  const saveReview = useCallback(
    async (
      comments: DiffComment[],
      viewed?: ViewedWrite,
      madeTo?: readonly DiffComment[]
    ): Promise<{ comments: DiffComment[]; reviewState?: MobileDiffReviewState } | undefined> => {
      const previous = screenState
      const sentReviewState =
        viewed?.state ?? (previous.kind === 'ready' ? previous.reviewState : undefined)
      const seq = ++saveSeqRef.current
      updateReadyState((state) => ({
        ...state,
        comments,
        reviewState: viewed?.state ?? state.reviewState
      }))
      try {
        const base = madeTo ?? (previous.kind === 'ready' ? previous.comments : comments)
        if (client?.getState() !== 'connected') {
          throw new Error(offlineRefusal())
        }
        const saved = await persistMobileDiffReview(client, worktreeId, comments, base, viewed)
        if (saved === undefined) {
          return undefined
        }
        const savedComments = normalizeMobileDiffComments(saved.diffComments ?? [], worktreeId)
        // Why: an older host drops a note list it can't parse and still answers with its old list.
        if (droppedAddedMobileDiffComment(base, comments, savedComments)) {
          throw new Error(
            translate(
              'session.useDiffReviewCommentActions.saveStateFailed',
              'Failed to save review state'
            )
          )
        }
        // Why: re-run the load-time merge so diffs changed since review stay unviewed.
        const hostReviewState =
          saved.mobileDiffReview === undefined
            ? undefined
            : mergeMobileDiffReviewState(
                normalizeMobileDiffReviewState(saved.mobileDiffReview),
                queue.flatMap((item) => reviewDescriptorFromItem(item) ?? []),
                Date.now()
              )
        // Apply the host's merged values only while what this save sent is still on screen; the newest
        // save's notes also replace a list that a rebuild read before it.
        updateReadyState((state) => ({
          ...state,
          comments:
            seq === saveSeqRef.current || state.comments === comments
              ? savedComments
              : state.comments,
          reviewState:
            hostReviewState && state.reviewState === sentReviewState
              ? hostReviewState
              : state.reviewState
        }))
        return { comments: savedComments, reviewState: hostReviewState }
      } catch (err) {
        if (previous.kind === 'ready') {
          updateReadyState((state) => ({
            ...state,
            // A newer save resends the whole note list, so only the newest may roll notes back.
            comments:
              seq === saveSeqRef.current ? [...(madeTo ?? previous.comments)] : state.comments,
            // Note saves don't carry Viewed marks, so a refused mark rolls back even under a newer save.
            reviewState:
              viewed && state.reviewState === viewed.state
                ? previous.reviewState
                : state.reviewState
          }))
        }
        triggerError()
        setActionError(
          lostWriteText(err) ??
            (err instanceof Error
              ? err.message
              : translate(
                  'session.useDiffReviewCommentActions.saveFailed',
                  'Failed to save review'
                ))
        )
        throw err
      }
    },
    [client, queue, screenState, setActionError, updateReadyState, worktreeId]
  )

  const saveReviewNotes = useCallback<SaveMobileDiffComments>(
    async (comments, base) => (await saveReview(comments, undefined, base))?.comments,
    [saveReview]
  )

  return { saveReview, saveReviewNotes }
}
