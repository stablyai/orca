import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import { showGitLabMutationError } from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function useGitLabPrimaryActions(
  item: GitLabWorkItem | null,
  itemId: string | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState,
  handleRefresh: () => void,
  onItemChanged: () => void
) {
  const {
    claimDetailsOwner,
    commentDraft,
    details,
    mountedRef,
    setActionInFlight,
    setCommentDraftState,
    setCommentSubmitting
  } = state
  const shownHeadSha = details?.headSha ?? null
  const handleClose = useCallback(async (): Promise<void> => {
    if (!item || !repoSelector || item.type !== 'mr') {
      return
    }
    setActionInFlight('close')
    const ownsResult = claimDetailsOwner()
    try {
      const res = await gitLabApiFor(repoSelector).closeMR({
        ...repoSelector,
        iid: item.number,
        projectRef: item.projectRef
      })
      if (res.ok) {
        if (mountedRef.current) {
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          toast.success(
            translate('auto.components.GitLabItemDialog.9b11cd233f', 'Closed MR !{{value0}}', {
              value0: item.number
            })
          )
        }
      } else if (mountedRef.current) {
        toast.error(codeHostErrorText(res))
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    } finally {
      onItemChanged()
      // Only while this MR is still shown: a switched-to item keeps its own read and busy state.
      if (ownsResult()) {
        setActionInFlight(null)
        // Why: a failed response doesn't prove the host kept the old state; reread on every attempted write.
        handleRefresh()
      }
    }
  }, [
    claimDetailsOwner,
    handleRefresh,
    item,
    mountedRef,
    onItemChanged,
    repoSelector,
    setActionInFlight
  ])

  const handleReopen = useCallback(async (): Promise<void> => {
    if (!item || !repoSelector || item.type !== 'mr') {
      return
    }
    setActionInFlight('reopen')
    const ownsResult = claimDetailsOwner()
    try {
      const res = await gitLabApiFor(repoSelector).reopenMR({
        ...repoSelector,
        iid: item.number,
        projectRef: item.projectRef
      })
      if (res.ok) {
        if (mountedRef.current) {
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          toast.success(
            translate('auto.components.GitLabItemDialog.865ea2703e', 'Reopened MR !{{value0}}', {
              value0: item.number
            })
          )
        }
      } else if (mountedRef.current) {
        toast.error(codeHostErrorText(res))
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    } finally {
      onItemChanged()
      if (ownsResult()) {
        setActionInFlight(null)
        handleRefresh()
      }
    }
  }, [
    claimDetailsOwner,
    handleRefresh,
    item,
    mountedRef,
    onItemChanged,
    repoSelector,
    setActionInFlight
  ])

  const handleMerge = useCallback(async (): Promise<void> => {
    if (!item || !repoSelector || item.type !== 'mr') {
      return
    }
    setActionInFlight('merge')
    const ownsResult = claimDetailsOwner()
    try {
      const res = await gitLabApiFor(repoSelector).mergeMR({
        ...repoSelector,
        iid: item.number,
        projectRef: item.projectRef,
        expectedHeadSha: shownHeadSha
      })
      if (res.ok) {
        if (mountedRef.current) {
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          toast.success(
            res.autoMerge
              ? translate('auto.components.GitHubItemDialog.a35ea5a0f6', 'Auto-merge enabled')
              : translate('auto.components.GitLabItemDialog.e089f62594', 'Merged MR !{{value0}}', {
                  value0: item.number
                })
          )
        }
      } else if (mountedRef.current) {
        toast.error(codeHostErrorText(res))
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    } finally {
      onItemChanged()
      if (ownsResult()) {
        setActionInFlight(null)
        handleRefresh()
      }
    }
  }, [
    claimDetailsOwner,
    handleRefresh,
    item,
    mountedRef,
    onItemChanged,
    repoSelector,
    setActionInFlight,
    shownHeadSha
  ])

  const handleSubmitComment = useCallback(async (): Promise<void> => {
    const bodyState = getCommentBodySubmitState(commentDraft)
    if (bodyState.status !== 'ready' || !item || !repoSelector) {
      return
    }
    setCommentSubmitting(true)
    const ownsResult = claimDetailsOwner()
    try {
      const res =
        item.type === 'mr'
          ? await gitLabApiFor(repoSelector).addMRComment({
              ...repoSelector,
              iid: item.number,
              body: bodyState.body,
              projectRef: item.projectRef
            })
          : await gitLabApiFor(repoSelector).addIssueComment({
              ...repoSelector,
              number: item.number,
              body: bodyState.body,
              projectRef: item.projectRef
            })
      if (res.ok) {
        if (mountedRef.current) {
          setCommentDraftState((current) =>
            current.itemId === itemId ? { itemId, value: '' } : current
          )
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          if (ownsResult()) {
            handleRefresh()
          }
        }
      } else if (mountedRef.current) {
        toast.error(codeHostErrorText(res))
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    } finally {
      if (ownsResult()) {
        setCommentSubmitting(false)
      }
    }
  }, [
    claimDetailsOwner,
    commentDraft,
    handleRefresh,
    item,
    itemId,
    mountedRef,
    repoSelector,
    setCommentDraftState,
    setCommentSubmitting
  ])

  return { handleClose, handleMerge, handleReopen, handleSubmitComment }
}

export type GitLabPrimaryActions = ReturnType<typeof useGitLabPrimaryActions>
