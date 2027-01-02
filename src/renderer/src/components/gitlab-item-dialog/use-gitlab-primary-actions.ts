import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { showGitLabMutationError } from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function useGitLabPrimaryActions(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState,
  handleRefresh: () => void,
  onItemChanged: () => void
) {
  const { claimDetailsOwner, commentDraft, details, mountedRef, sendComment, setActionInFlight } =
    state
  const shownHeadSha = details?.headSha ?? null
  // `send` names the request and `done` its success message; the rest is the same for every action.
  const runMergeRequestAction = useCallback(
    async <Success extends { ok: true }>(
      action: 'close' | 'reopen' | 'merge',
      send: (
        api: ReturnType<typeof gitLabApiFor>,
        target: GitLabDialogRepoSelector & Pick<GitLabWorkItem, 'projectRef'> & { iid: number }
      ) => Promise<Success | { ok: false; error: string }>,
      done: (iid: number, result: Success) => string
    ): Promise<void> => {
      if (!item || !repoSelector || item.type !== 'mr') {
        return
      }
      setActionInFlight(action)
      const { ownsSession, stillOnSameItem } = claimDetailsOwner()
      try {
        const res = await send(gitLabApiFor(repoSelector), {
          ...repoSelector,
          iid: item.number,
          projectRef: item.projectRef
        })
        if (res.ok) {
          if (mountedRef.current) {
            useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
            toast.success(done(item.number, res))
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
        if (ownsSession()) {
          setActionInFlight(null)
        }
        if (stillOnSameItem()) {
          handleRefresh()
        }
      }
    },
    [
      claimDetailsOwner,
      handleRefresh,
      item,
      mountedRef,
      onItemChanged,
      repoSelector,
      setActionInFlight
    ]
  )

  const handleClose = useCallback(
    () =>
      runMergeRequestAction(
        'close',
        (api, target) => api.closeMR(target),
        (iid) =>
          translate('auto.components.GitLabItemDialog.9b11cd233f', 'Closed MR !{{value0}}', {
            value0: iid
          })
      ),
    [runMergeRequestAction]
  )

  const handleReopen = useCallback(
    () =>
      runMergeRequestAction(
        'reopen',
        (api, target) => api.reopenMR(target),
        (iid) =>
          translate('auto.components.GitLabItemDialog.865ea2703e', 'Reopened MR !{{value0}}', {
            value0: iid
          })
      ),
    [runMergeRequestAction]
  )

  const handleMerge = useCallback(
    () =>
      runMergeRequestAction(
        'merge',
        (api, target) => api.mergeMR({ ...target, expectedHeadSha: shownHeadSha }),
        (iid, res) =>
          res.autoMerge
            ? translate('auto.components.GitHubItemDialog.a35ea5a0f6', 'Auto-merge enabled')
            : translate('auto.components.GitLabItemDialog.e089f62594', 'Merged MR !{{value0}}', {
                value0: iid
              })
      ),
    [runMergeRequestAction, shownHeadSha]
  )

  const handleSubmitComment = useCallback(async (): Promise<void> => {
    const bodyState = getCommentBodySubmitState(commentDraft)
    if (bodyState.status !== 'ready' || !item || !repoSelector) {
      return
    }
    const { stillOnSameItem } = claimDetailsOwner()
    await sendComment(async () => {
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
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          if (stillOnSameItem()) {
            handleRefresh()
          }
        }
      } else if (mountedRef.current) {
        toast.error(codeHostErrorText(res))
      }
      return res.ok
    }).catch((error: unknown) => {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    })
  }, [claimDetailsOwner, commentDraft, handleRefresh, item, mountedRef, repoSelector, sendComment])

  return { handleClose, handleMerge, handleReopen, handleSubmitComment }
}

export type GitLabPrimaryActions = ReturnType<typeof useGitLabPrimaryActions>
