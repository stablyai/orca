import { useCallback, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  hasUnsentReviewText,
  savedReviewTextKey,
  useUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { useMountedRef } from '@/hooks/useMountedRef'
import { KeyedEntityStore } from '@/store/keyed-subscriptions/keyed-entity-store'
import type { GitLabAssignableUser, GitLabWorkItemDetails } from '#shared/gitlab/gitlab-types'
import {
  type GitLabCommentAnchor,
  gitLabCommentAnchor,
  movedGitLabCommentLine
} from '#shared/gitlab/mr-inline-comment-position'
import { inlineCommentLineNumber } from './inline-comment-line'
import type { JobTraceState } from './gitlab-item-dialog-parts'

type InlineCommentDraft = {
  filePath: string
  line: string
  diffRefKey: string
  baseSha?: string
  basePath?: string
  diff?: string
  anchor?: GitLabCommentAnchor
}

const inlineCommentDrafts = new KeyedEntityStore<InlineCommentDraft>()

export function createGitLabDialogOwner(
  initialOwner: string | null,
  mountedRef: { readonly current: boolean }
) {
  let session = { owner: initialOwner }
  return {
    commit(owner: string | null) {
      if (session.owner !== owner) {
        session = { owner }
      }
    },
    claim() {
      const claimed = session
      // A reopened item can refresh from the host, but only the original session can apply a response.
      return {
        ownsSession: () => mountedRef.current && session === claimed,
        stillOnSameItem: () => mountedRef.current && session.owner === claimed.owner
      }
    }
  }
}

export function useGitLabItemDialogState(detailsOwner: string | null) {
  const [details, setDetails] = useState<GitLabWorkItemDetails | null>(null)
  const [shownOwner, setShownOwner] = useState(detailsOwner)
  if (shownOwner !== detailsOwner) {
    // Why: drop before paint so a switched target never shows, or edits, the previous one's details (reviewers included).
    setShownOwner(detailsOwner)
    setDetails(null)
  }
  const mountedRef = useMountedRef()
  const [ownerTracker] = useState(() => createGitLabDialogOwner(detailsOwner, mountedRef))
  // Discarded renders must not change which session owns pending writes.
  useLayoutEffect(() => {
    ownerTracker.commit(detailsOwner)
  }, [detailsOwner, ownerTracker])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const comment = useUnsentReviewText(
    savedReviewTextKey(detailsOwner && `gitlab\0${detailsOwner}`, 'comment')
  )
  const inlineCommentKey = `gitlab\0${detailsOwner}\0inline`
  const inlineComment = useUnsentReviewText(inlineCommentKey)
  const [resolvingThreadId, setResolvingThreadId] = useState<string | null>(null)
  const [editingDetails, setEditingDetails] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [bodyDraft, setBodyDraft] = useState('')
  const [labelDraft, setLabelDraft] = useState('')
  const [labelOptions, setLabelOptions] = useState<string[] | null>(null)
  const [labelOptionsLoading, setLabelOptionsLoading] = useState(false)
  const [detailsSaving, setDetailsSaving] = useState(false)
  const [reviewerOptions, setReviewerOptions] = useState<GitLabAssignableUser[] | null>(null)
  const [reviewerOptionsLoading, setReviewerOptionsLoading] = useState(false)
  const [reviewerUpdating, setReviewerUpdating] = useState(false)
  const [reviewerDraftId, setReviewerDraftId] = useState('')
  const inlineCommentDraft = useSyncExternalStore(
    useCallback(
      (listener: () => void) => {
        const unsubscribe = inlineCommentDrafts.subscribeKey(detailsOwner ?? '', listener)
        return () => {
          unsubscribe()
          if (detailsOwner && !hasUnsentReviewText(inlineCommentKey)) {
            inlineCommentDrafts.delete(detailsOwner)
          }
        }
      },
      [detailsOwner, inlineCommentKey]
    ),
    () => (detailsOwner ? inlineCommentDrafts.get(detailsOwner) : undefined)
  )
  // A kept file may have left the merge request since.
  const inlineFile = details?.files?.find((file) => file.path === inlineCommentDraft?.filePath)
  const inlineCommentFilePath = inlineFile?.path ?? ''
  const { baseSha, startSha, headSha } = details ?? {}
  const diffRefKey = `${baseSha ?? ''}/${startSha ?? ''}/${headSha ?? ''}`
  const inlineCommentLine = useMemo(() => {
    const draft = inlineCommentDraft
    if (!draft || draft.diffRefKey === diffRefKey) {
      return draft?.line ?? ''
    }
    // Old coordinates only identify the same code when the base file is unchanged.
    if (
      !inlineFile ||
      !baseSha ||
      draft.baseSha !== baseSha ||
      draft.basePath !== (inlineFile.oldPath ?? inlineFile.path)
    ) {
      return ''
    }
    // GitLab omits the diff of a large file, so a missing one proves nothing.
    if (inlineFile.diff && inlineFile.diff === draft.diff) {
      return draft.line
    }
    const moved = draft.anchor && movedGitLabCommentLine(inlineFile.diff, draft.anchor)
    return moved === undefined ? '' : String(moved)
  }, [baseSha, diffRefKey, inlineCommentDraft, inlineFile])
  const setInlineTarget = (filePath: string, line: string) => {
    if (!detailsOwner) {
      return
    }
    const file = details?.files?.find((row) => row.path === filePath)
    const number = inlineCommentLineNumber(line)
    const anchor = number === null ? undefined : gitLabCommentAnchor(file?.diff, number)
    inlineCommentDrafts.set(detailsOwner, {
      filePath,
      line,
      diffRefKey,
      baseSha,
      basePath: file?.oldPath ?? file?.path,
      diff: file?.diff,
      anchor
    })
  }
  const clearInlineCommentTarget = useCallback(() => {
    // While the sheet is open the target stays for the next comment on the same file.
    if (!detailsOwner || inlineCommentDrafts.keyListenerCount(detailsOwner) > 0) {
      return
    }
    const current = inlineCommentDrafts.get(detailsOwner)
    // The sent line can differ from the stored one after a push; the same target may have been picked again.
    if (
      current === inlineCommentDraft ||
      (current?.filePath === inlineCommentFilePath && current.line === inlineCommentLine)
    ) {
      inlineCommentDrafts.delete(detailsOwner)
    }
  }, [detailsOwner, inlineCommentDraft, inlineCommentFilePath, inlineCommentLine])
  const [expandedJobId, setExpandedJobId] = useState<number | null>(null)
  const [jobTraceById, setJobTraceById] = useState<Record<number, JobTraceState>>({})
  const [retryingJobId, setRetryingJobId] = useState<number | null>(null)
  const [actionInFlight, setActionInFlight] = useState<'close' | 'reopen' | 'merge' | null>(null)

  return {
    actionInFlight,
    bodyDraft,
    claimDetailsOwner: ownerTracker.claim,
    clearInlineCommentTarget,
    commentDraft: comment.body,
    commentSubmitting: comment.sending,
    details,
    detailsSaving,
    editingDetails,
    error,
    expandedJobId,
    inlineCommentBody: inlineComment.body,
    inlineCommentFilePath,
    inlineCommentLine,
    inlineCommentSubmitting: inlineComment.sending,
    jobTraceById,
    labelDraft,
    labelOptions,
    labelOptionsLoading,
    loading,
    mountedRef,
    refreshNonce,
    resolvingThreadId,
    retryingJobId,
    reviewerDraftId,
    reviewerOptions,
    reviewerOptionsLoading,
    reviewerUpdating,
    sendComment: comment.send,
    sendInlineComment: inlineComment.send,
    setActionInFlight,
    setBodyDraft,
    setDetails,
    setDetailsSaving,
    setEditingDetails,
    setError,
    setExpandedJobId,
    setInlineCommentBody: inlineComment.setBody,
    setInlineCommentFilePath: (path: string) => setInlineTarget(path, inlineCommentLine),
    setInlineCommentLine: (line: string) =>
      setInlineTarget(inlineCommentDraft?.filePath ?? '', line),
    setJobTraceById,
    setLabelDraft,
    setLabelOptions,
    setLabelOptionsLoading,
    setLoading,
    setRefreshNonce,
    setResolvingThreadId,
    setRetryingJobId,
    setReviewerDraftId,
    setReviewerOptions,
    setReviewerOptionsLoading,
    setReviewerUpdating,
    setTitleDraft,
    titleDraft,
    updateCommentDraft: comment.setBody
  }
}

export type GitLabItemDialogState = ReturnType<typeof useGitLabItemDialogState>
