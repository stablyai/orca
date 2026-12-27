import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type {
  DiffComment,
  MobileDiffReviewState
} from '../../../../../src/shared/file-review/diff-comment-types'
import { triggerError } from '../../../platform/haptics/haptics'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { persistMobileDiffReview, type ViewedWrite } from './mobile-review-notes-operations'
import { droppedAddedMobileDiffComment, normalizeMobileDiffComments } from './mobile-diff-comments'
import {
  mergeMobileDiffReviewState,
  normalizeMobileDiffReviewState
} from '../diff-state/mobile-diff-review-state'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import {
  reviewDescriptorFromItem,
  type ReviewScreenState
} from '../diff-state/mobile-diff-review-screen-model'

type ReviewSaveInput = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  screenState: ReviewScreenState
  queue: readonly MobileDiffReviewQueueItem[]
  setScreenState: Dispatch<SetStateAction<ReviewScreenState>>
  setActionError: Dispatch<SetStateAction<string | null>>
}

/** Optimistic note and Viewed saves that settle to the host's merged reply or roll back. */
export function useMobileDiffReviewSave(input: ReviewSaveInput) {
  const { client, connState, worktreeId, screenState, queue, setScreenState, setActionError } =
    input

  const updateReadyState = useCallback(
    (updater: (state: Extract<ReviewScreenState, { kind: 'ready' }>) => ReviewScreenState) => {
      setScreenState((prev) => (prev.kind === 'ready' ? updater(prev) : prev))
    },
    [setScreenState]
  )

  const saveSeqRef = useRef(0)
  /** Saves notes, plus a Viewed change when given; resolves with the host's review state. */
  const saveReview = useCallback(
    async (
      comments: DiffComment[],
      viewed?: ViewedWrite
    ): Promise<MobileDiffReviewState | undefined> => {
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
        const base = previous.kind === 'ready' ? previous.comments : comments
        if (!client || connState !== 'connected') {
          throw new Error(translate('common.waitingForHost', 'Waiting for host…'))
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
        return hostReviewState
      } catch (err) {
        if (previous.kind === 'ready') {
          updateReadyState((state) => ({
            ...state,
            // A newer save resends the whole note list, so only the newest may roll notes back.
            comments: seq === saveSeqRef.current ? previous.comments : state.comments,
            // Note saves don't carry Viewed marks, so a refused mark rolls back even under a newer save.
            reviewState:
              viewed && state.reviewState === viewed.state
                ? previous.reviewState
                : state.reviewState
          }))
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
    [client, connState, queue, screenState, setActionError, updateReadyState, worktreeId]
  )

  const saveReviewNotes = useCallback(
    async (comments: DiffComment[]) => {
      await saveReview(comments)
    },
    [saveReview]
  )

  return { saveReview, saveReviewNotes }
}
