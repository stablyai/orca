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
} from '#shared/gitlab/gitlab-types'
import { getGitLabContextLineOldNumber } from '#shared/gitlab/mr-inline-comment-position'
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
    clearInlineCommentTarget,
    details,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    mountedRef,
    reviewerOptions,
    reviewerOptionsLoading,
    sendInlineComment,
    setDetails,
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
    const { ownsSession } = claimDetailsOwner()
    try {
      // Opened by the user's reviewer-picker click, so it may start a stopped WSL distro.
      const users = await gitLabApiFor(repoSelector).listAssignableUsers({
        ...repoSelector,
        wakeWslDistro: true
      })
      if (ownsSession()) {
        setReviewerOptions(dedupeGitLabUsers(users))
      }
    } catch {
      // Options stay unset so the next click asks again.
    } finally {
      if (ownsSession()) {
        setReviewerOptionsLoading(false)
      }
    }
  }, [
    claimDetailsOwner,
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
      const { ownsSession, stillOnSameItem } = claimDetailsOwner()
      try {
        // GitLab replaces the whole list, so start from who is on it now, not when the dialog opened.
        const fresh = await gitLabApiFor(repoSelector).workItemDetails({ ...target, type: 'mr' })
        if (!fresh?.reviewers) {
          if (stillOnSameItem()) {
            toast.error(
              translate(
                'auto.components.GitLabItemDialog.gitlabActionFailed',
                'GitLab action failed.'
              )
            )
          }
          return
        }
        const currentReviewers = dedupeGitLabUsers(fresh.reviewers)
        const reviewerKey = gitLabUserKey(reviewer)
        const others = currentReviewers.filter((row) => gitLabUserKey(row) !== reviewerKey)
        const nextReviewers = requested ? [...others, reviewer] : others
        const reviewerIds = nextReviewers.flatMap((row) => row.id ?? [])
        if (reviewerIds.length !== nextReviewers.length) {
          if (stillOnSameItem()) {
            toast.error(
              translate(
                'auto.components.GitLabItemDialog.ceaf7c30c7',
                'Reviewer id is unavailable for this GitLab user.'
              )
            )
          }
          return
        }
        const alreadyDone = nextReviewers.length === currentReviewers.length
        const result: GitLabMRReviewersUpdateResult = alreadyDone
          ? { ok: true, reviewers: currentReviewers }
          : await gitLabApiFor(repoSelector).updateMRReviewers({ ...target, reviewerIds })
        if (!stillOnSameItem() || (result.ok && !ownsSession())) {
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
        if (ownsSession()) {
          setReviewerUpdating(false)
        }
        if (stillOnSameItem()) {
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
    const { baseSha, startSha, headSha } = details
    if (!baseSha || !startSha || !headSha) {
      toast.error(
        translate(
          'auto.components.GitLabItemDialog.ffdd9a78e1',
          'MR diff refs are unavailable for inline comments.'
        )
      )
      return
    }
    const oldLine = getGitLabContextLineOldNumber(file.diff, line)
    const { ownsSession, stillOnSameItem } = claimDetailsOwner()
    const sent = await sendInlineComment(async () => {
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
          baseSha,
          startSha,
          headSha
        }
      })
      if (!mountedRef.current) {
        return result.ok
      }
      if (result.ok) {
        if (ownsSession()) {
          setDetails((current) =>
            current ? { ...current, comments: [...current.comments, result.comment] } : current
          )
        } else if (stillOnSameItem()) {
          handleRefresh()
        }
        useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
        toast.success(
          translate('auto.components.GitLabItemDialog.60c13320c4', 'Inline comment added')
        )
      } else {
        toast.error(codeHostErrorText(result))
      }
      return result.ok
    }).catch((error: unknown) => {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
      return false
    })
    if (sent) {
      clearInlineCommentTarget()
    }
  }, [
    claimDetailsOwner,
    clearInlineCommentTarget,
    details,
    handleRefresh,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    item,
    mountedRef,
    repoSelector,
    sendInlineComment,
    setDetails
  ])

  const handleResolveDiscussion = useCallback(
    async (threadId: string, resolved: boolean): Promise<void> => {
      if (!item || !repoSelector || item.type !== 'mr') {
        return
      }
      setResolvingThreadId(threadId)
      const { ownsSession, stillOnSameItem } = claimDetailsOwner()
      try {
        const res = await gitLabApiFor(repoSelector).resolveMRDiscussion({
          ...repoSelector,
          iid: item.number,
          discussionId: threadId,
          resolved,
          projectRef: item.projectRef
        })
        if (res.ok) {
          if (ownsSession()) {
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
          } else if (stillOnSameItem()) {
            handleRefresh()
          }
        } else if (mountedRef.current) {
          toast.error(codeHostErrorText(res))
        }
      } catch (error) {
        if (mountedRef.current) {
          showGitLabMutationError(error)
        }
      } finally {
        if (ownsSession()) {
          setResolvingThreadId(null)
        }
      }
    },
    [
      claimDetailsOwner,
      handleRefresh,
      item,
      mountedRef,
      repoSelector,
      setDetails,
      setResolvingThreadId
    ]
  )

  return {
    handleChangeReviewer,
    handleResolveDiscussion,
    handleSubmitInlineComment,
    loadGitLabReviewerOptions
  }
}

export type GitLabReviewActions = ReturnType<typeof useGitLabReviewActions>
