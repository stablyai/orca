import { inlineCommentLineNumber } from './inline-comment-line'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  GitLabAssignableUser,
  GitLabMRFile,
  GitLabWorkItem
} from '../../../../shared/gitlab/gitlab-types'
import { gitLabMRFileContentsReader } from './gitlab-mr-file-contents-reader'
import { getGitLabContextLineOldNumber } from '../../../../shared/gitlab/mr-inline-comment-position'
import { dedupeGitLabUsers, showGitLabMutationError } from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function useGitLabReviewActions(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState,
  handleRefresh: () => void
) {
  const {
    claimDetailsOwner,
    details,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    mountedRef,
    reviewerOptions,
    reviewerOptionsLoading,
    setDetails,
    setInlineCommentBody,
    setInlineCommentSubmitting,
    setResolvingThreadId,
    setReviewerDraftId,
    setReviewerOptions,
    setReviewerOptionsLoading,
    setReviewerUpdating
  } = state
  const loadGitLabReviewerOptions = useCallback(async (): Promise<void> => {
    if (!repoSelector || reviewerOptions !== null || reviewerOptionsLoading) {
      return
    }
    setReviewerOptionsLoading(true)
    const ownsResult = claimDetailsOwner()
    try {
      // Opened by the user's reviewer-picker click, so it may start a stopped WSL distro (E9).
      const users = await gitLabApiFor(repoSelector).listAssignableUsers({
        ...repoSelector,
        wakeWslDistro: true
      })
      if (ownsResult()) {
        setReviewerOptions(dedupeGitLabUsers(users))
      }
    } catch {
      if (ownsResult()) {
        setReviewerOptions([])
      }
    } finally {
      if (mountedRef.current) {
        setReviewerOptionsLoading(false)
      }
    }
  }, [
    claimDetailsOwner,
    mountedRef,
    repoSelector,
    reviewerOptions,
    reviewerOptionsLoading,
    setReviewerOptions,
    setReviewerOptionsLoading
  ])

  const handleSetReviewers = useCallback(
    async (nextReviewers: GitLabAssignableUser[]): Promise<void> => {
      if (!repoSelector || !item || !details || item.type !== 'mr') {
        return
      }
      const reviewerIds = nextReviewers
        .map((reviewer) => reviewer.id)
        .filter((id): id is number => typeof id === 'number')
      if (reviewerIds.length !== nextReviewers.length) {
        toast.error(
          translate(
            'auto.components.GitLabItemDialog.ceaf7c30c7',
            'Reviewer id is unavailable for this GitLab user.'
          )
        )
        return
      }
      setReviewerUpdating(true)
      const ownsResult = claimDetailsOwner()
      try {
        const result = await gitLabApiFor(repoSelector).updateMRReviewers({
          ...repoSelector,
          iid: item.number,
          reviewerIds,
          projectRef: details.item.projectRef ?? item.projectRef ?? null
        })
        if (!ownsResult()) {
          return
        }
        if (result.ok) {
          setDetails((current) =>
            current ? { ...current, reviewers: dedupeGitLabUsers(result.reviewers) } : current
          )
          setReviewerDraftId('')
          setReviewerOptions((current) =>
            current ? dedupeGitLabUsers([...current, ...result.reviewers]) : current
          )
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
        } else {
          toast.error(codeHostErrorText(result))
        }
      } catch (error) {
        if (mountedRef.current) {
          showGitLabMutationError(error)
        }
      } finally {
        // Only while this item is still shown: a switched-to item keeps its own read and busy state.
        if (ownsResult()) {
          setReviewerUpdating(false)
          // Why: a failed response doesn't prove the host kept the old reviewers; reread on every attempted write.
          handleRefresh()
        }
      }
    },
    [
      claimDetailsOwner,
      details,
      handleRefresh,
      item,
      mountedRef,
      repoSelector,
      setDetails,
      setReviewerDraftId,
      setReviewerOptions,
      setReviewerUpdating
    ]
  )

  const postInlineComment = useCallback(
    async (file: GitLabMRFile, line: number, body: string): Promise<boolean> => {
      if (!repoSelector || !item || !details || item.type !== 'mr') {
        return false
      }
      if (!details.baseSha || !details.startSha || !details.headSha) {
        toast.error(
          translate(
            'auto.components.GitLabItemDialog.ffdd9a78e1',
            'MR diff refs are unavailable for inline comments.'
          )
        )
        return false
      }
      const oldLine = getGitLabContextLineOldNumber(file.diff, line)
      const ownsResult = claimDetailsOwner()
      try {
        const result = await gitLabApiFor(repoSelector).addMRInlineComment({
          ...repoSelector,
          iid: item.number,
          projectRef: details.item.projectRef ?? item.projectRef ?? null,
          input: {
            body,
            path: file.path,
            ...(file.oldPath ? { oldPath: file.oldPath } : {}),
            line,
            ...(oldLine !== undefined ? { oldLine } : {}),
            baseSha: details.baseSha,
            startSha: details.startSha,
            headSha: details.headSha
          }
        })
        if (!mountedRef.current) {
          return false
        }
        if (!result.ok) {
          toast.error(codeHostErrorText(result))
          return false
        }
        if (ownsResult()) {
          setDetails((current) =>
            current ? { ...current, comments: [...current.comments, result.comment] } : current
          )
        }
        useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
        toast.success(
          translate('auto.components.GitLabItemDialog.60c13320c4', 'Inline comment added')
        )
        return true
      } catch (error) {
        if (mountedRef.current) {
          showGitLabMutationError(error)
        }
        return false
      }
    },
    [claimDetailsOwner, details, item, mountedRef, repoSelector, setDetails]
  )

  const handleSubmitInlineComment = useCallback(async (): Promise<void> => {
    const file = (details?.files ?? []).find((row) => row.path === inlineCommentFilePath)
    const line = inlineCommentLineNumber(inlineCommentLine)
    const bodyState = getCommentBodySubmitState(inlineCommentBody)
    if (!file || line === null || bodyState.status !== 'ready') {
      return
    }
    setInlineCommentSubmitting(true)
    const ownsResult = claimDetailsOwner()
    try {
      if ((await postInlineComment(file, line, bodyState.body)) && ownsResult()) {
        // Text typed while this comment was sending stays.
        setInlineCommentBody((current) => (current === inlineCommentBody ? '' : current))
      }
    } finally {
      if (ownsResult()) {
        setInlineCommentSubmitting(false)
      }
    }
  }, [
    claimDetailsOwner,
    details,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    postInlineComment,
    setInlineCommentBody,
    setInlineCommentSubmitting
  ])

  /** A comment typed on a line of the Monaco diff; `line` counts new-file lines. */
  const handleAddLineComment = useCallback(
    async (path: string, line: number, body: string): Promise<boolean> => {
      const file = (details?.files ?? []).find((row) => row.path === path)
      const bodyState = getCommentBodySubmitState(body)
      if (!file || bodyState.status !== 'ready') {
        return false
      }
      return postInlineComment(file, line, bodyState.body)
    },
    [details, postInlineComment]
  )

  const projectRef = details?.item.projectRef ?? item?.projectRef ?? null
  const readMRFileContents = useMemo(
    () => gitLabMRFileContentsReader(repoSelector, projectRef),
    [projectRef, repoSelector]
  )

  const handleResolveDiscussion = useCallback(
    async (threadId: string, resolved: boolean): Promise<void> => {
      if (!item || !repoSelector || item.type !== 'mr') {
        return
      }
      setResolvingThreadId(threadId)
      try {
        const res = await gitLabApiFor(repoSelector).resolveMRDiscussion({
          ...repoSelector,
          iid: item.number,
          discussionId: threadId,
          resolved
        })
        if (res.ok) {
          if (mountedRef.current) {
            setDetails((current) =>
              current
                ? {
                    ...current,
                    comments: current.comments.map((comment) =>
                      comment.threadId === threadId ? { ...comment, isResolved: resolved } : comment
                    )
                  }
                : current
            )
            useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          }
        } else if (mountedRef.current) {
          toast.error(codeHostErrorText(res))
        }
      } catch (error) {
        if (mountedRef.current) {
          showGitLabMutationError(error)
        }
      } finally {
        if (mountedRef.current) {
          setResolvingThreadId(null)
        }
      }
    },
    [item, repoSelector, mountedRef, setDetails, setResolvingThreadId]
  )

  return {
    handleResolveDiscussion,
    handleSetReviewers,
    handleSubmitInlineComment,
    handleAddLineComment,
    readMRFileContents,
    repoPath: repoSelector?.repoPath ?? '',
    loadGitLabReviewerOptions
  }
}

export type GitLabReviewActions = ReturnType<typeof useGitLabReviewActions>
