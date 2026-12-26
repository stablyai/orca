import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  GitLabAssignableUser,
  GitLabMRReviewersUpdateResult,
  GitLabWorkItem
} from '../../../../shared/gitlab/gitlab-types'
import {
  dedupeGitLabUsers,
  gitLabUserKey,
  showGitLabMutationError
} from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { useGitLabInlineCommentActions } from './use-gitlab-inline-comment-actions'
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
    mountedRef,
    reviewerOptions,
    reviewerOptionsLoading,
    setDetails,
    setResolvingThreadId,
    setReviewerDraftId,
    setReviewerOptions,
    setReviewerOptionsLoading,
    setReviewerUpdating
  } = state
  const { handleAddInlineComment, handleSubmitInlineComment } = useGitLabInlineCommentActions(
    item,
    repoSelector,
    state
  )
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
          if (ownsResult()) {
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
          if (ownsResult()) {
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
    handleAddInlineComment,
    handleChangeReviewer,
    handleResolveDiscussion,
    handleSubmitInlineComment,
    loadGitLabReviewerOptions
  }
}

export type GitLabReviewActions = ReturnType<typeof useGitLabReviewActions>
