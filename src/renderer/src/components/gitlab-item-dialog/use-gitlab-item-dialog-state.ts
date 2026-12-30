import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  hasUnsentReviewText,
  useUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { useMountedRef } from '@/hooks/useMountedRef'
import { KeyedEntityStore } from '@/store/keyed-subscriptions/keyed-entity-store'
import type {
  GitLabAssignableUser,
  GitLabWorkItemDetails
} from '../../../../shared/gitlab/gitlab-types'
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
  anchor?: GitLabCommentAnchor
}

const inlineCommentDrafts = new KeyedEntityStore<InlineCommentDraft>()

export function useGitLabItemDialogState(detailsOwner: string | null) {
  const [details, setDetails] = useState<GitLabWorkItemDetails | null>(null)
  const [shownOwner, setShownOwner] = useState(detailsOwner)
  if (shownOwner !== detailsOwner) {
    // Why: drop before paint so a switched target never shows, or edits, the previous one's details (reviewers included).
    setShownOwner(detailsOwner)
    setDetails(null)
  }
  // The committed owner: a render React discards must not let a late result claim a target never shown.
  const detailsOwnerRef = useRef(detailsOwner)
  useLayoutEffect(() => {
    detailsOwnerRef.current = detailsOwner
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const comment = useUnsentReviewText(`gitlab\0${detailsOwner}\0comment`)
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
  const { line: inlineCommentLine, stale: inlineCommentTargetStale } = useMemo(() => {
    const draft = inlineCommentDraft
    if (!draft || draft.diffRefKey === diffRefKey) {
      return { line: draft?.line ?? '', stale: false }
    }
    // Old coordinates only identify the same code when the base file is unchanged.
    const sameBaseFile =
      inlineFile &&
      baseSha &&
      draft.baseSha === baseSha &&
      draft.basePath === (inlineFile.oldPath ?? inlineFile.path)
    const moved =
      sameBaseFile && draft.anchor
        ? movedGitLabCommentLine(inlineFile.diff, draft.anchor)
        : undefined
    return moved === undefined
      ? { line: draft.line, stale: inlineCommentLineNumber(draft.line) !== null }
      : { line: String(moved), stale: false }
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
  const mountedRef = useMountedRef()
  // A late provider result may set details/options only while the dialog still targets the owner it began for.
  const claimDetailsOwner = useCallback((): (() => boolean) => {
    const owner = detailsOwnerRef.current
    return () => mountedRef.current && detailsOwnerRef.current === owner
  }, [mountedRef])

  return {
    actionInFlight,
    bodyDraft,
    claimDetailsOwner,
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
    inlineCommentTargetStale,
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
    setInlineCommentFilePath: (path: string) =>
      setInlineTarget(path, inlineCommentTargetStale ? '' : inlineCommentLine),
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
