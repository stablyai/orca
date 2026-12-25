import { inlineCommentLineNumber } from './inline-comment-line'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  GitLabAssignableUser,
  GitLabMRReviewersUpdateResult,
  GitLabWorkItem
} from '../../../../shared/gitlab/gitlab-types'
import { getGitLabContextLineOldNumber } from '../../../../shared/gitlab/mr-inline-comment-position'
import {
  dedupeGitLabUsers,
  gitLabUserKey,
  showGitLabMutationError
} from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function useGitLabReviewActions(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState,
  handleRefresh: () => void,
  onItemChanged: () => void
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
      // Opened by the user's reviewer-picker click, so it may start a stopped WSL distro.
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

  const handleChangeReviewer = useCallback(
    async (reviewer: GitLabAssignableUser, requested: boolean): Promise<void> => {
      if (!repoSelector || !item || !details || item.type !== 'mr') {
        return
      }
      const target = {
        ...repoSelector,
        iid: item.number,
        projectRef: details.item.projectRef ?? item.projectRef ?? null
      }
      setReviewerUpdating(true)
      const ownsResult = claimDetailsOwner()
      try {
        // GitLab replaces the whole list, so start from who is on it now, not when the dialog opened.
        const fresh = await gitLabApiFor(repoSelector).workItemDetails({ ...target, type: 'mr' })
        if (!fresh?.reviewers) {
          toast.error(
            requested
              ? translate(
                  'auto.components.PullRequestPage.2560588245',
                  'Failed to request reviewer'
                )
              : translate(
                  'auto.components.PullRequestPage.c798fa0ec7',
                  'Failed to remove reviewer'
                ),
            {
              description: translate(
                'auto.components.GitLabItemDialog.itemLoadFailed',
                'Could not load this item. Refresh to try again.'
              )
            }
          )
          return
        }
        const currentReviewers = dedupeGitLabUsers(fresh.reviewers)
        const reviewerKey = gitLabUserKey(reviewer)
        const others = currentReviewers.filter((row) => gitLabUserKey(row) !== reviewerKey)
        const nextReviewers = requested ? [...others, reviewer] : others
        const reviewerIds = nextReviewers.flatMap((row) => row.id ?? [])
        if (reviewerIds.length !== nextReviewers.length) {
          toast.error(
            translate(
              'auto.components.GitLabItemDialog.ceaf7c30c7',
              'Reviewer id is unavailable for this GitLab user.'
            )
          )
          return
        }
        const alreadyDone = nextReviewers.length === currentReviewers.length
        const result: GitLabMRReviewersUpdateResult = alreadyDone
          ? { ok: true, reviewers: currentReviewers }
          : await gitLabApiFor(repoSelector).updateMRReviewers({ ...target, reviewerIds })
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
        onItemChanged()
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
      onItemChanged,
      repoSelector,
      setDetails,
      setReviewerDraftId,
      setReviewerOptions,
      setReviewerUpdating
    ]
  )

  const handleSubmitInlineComment = useCallback(async (): Promise<void> => {
    if (!repoSelector || !item || !details || item.type !== 'mr') {
      return
    }
    const file = (details.files ?? []).find((row) => row.path === inlineCommentFilePath)
    const line = inlineCommentLineNumber(inlineCommentLine)
    const bodyState = getCommentBodySubmitState(inlineCommentBody)
    if (!file || line === null || bodyState.status !== 'ready') {
      return
    }
    if (!details.baseSha || !details.startSha || !details.headSha) {
      toast.error(
        translate(
          'auto.components.GitLabItemDialog.ffdd9a78e1',
          'MR diff refs are unavailable for inline comments.'
        )
      )
      return
    }
    const oldLine = getGitLabContextLineOldNumber(file.diff, line)
    setInlineCommentSubmitting(true)
    const ownsResult = claimDetailsOwner()
    try {
      const result = await gitLabApiFor(repoSelector).addMRInlineComment({
        ...repoSelector,
        iid: item.number,
        projectRef: details.item.projectRef ?? item.projectRef ?? null,
        input: {
          body: bodyState.body,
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
        return
      }
      if (result.ok) {
        if (ownsResult()) {
          setDetails((current) =>
            current ? { ...current, comments: [...current.comments, result.comment] } : current
          )
          // Text typed while this comment was sending stays.
          setInlineCommentBody((current) => (current === inlineCommentBody ? '' : current))
        }
        useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
        toast.success(
          translate('auto.components.GitLabItemDialog.60c13320c4', 'Inline comment added')
        )
      } else {
        toast.error(codeHostErrorText(result))
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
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
    item,
    mountedRef,
    repoSelector,
    setDetails,
    setInlineCommentBody,
    setInlineCommentSubmitting
  ])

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
          resolved,
          projectRef: item.projectRef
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
    handleChangeReviewer,
    handleResolveDiscussion,
    handleSubmitInlineComment,
    loadGitLabReviewerOptions
  }
}

export type GitLabReviewActions = ReturnType<typeof useGitLabReviewActions>
