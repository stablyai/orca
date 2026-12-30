import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { requireGitHubTaskTarget } from './github-task-identity'
import type { HostedCommentReviewActionsModel } from './use-mobile-tasks-hosted-comment-review-actions'
import { useCallback } from 'react'
import {
  githubPullRequestMerge,
  gitlabMergeRequestMerge,
  linearIssueUpdate
} from './mobile-task-item-state-operations'
import type { LinearState } from '../mobile-tasks-provider-detail-types'
import type { HostedReviewMergeMethod, TaskItem } from '../mobile-tasks-project-workspace-types'
import { isGitHubPrMergeBlocked } from './mobile-tasks-item-comments'
import { createLinearTask } from './mobile-tasks-item-mapping'

export type useMobileTasksMergeAndLinearStatusActionsInput = Pick<
  HostedCommentReviewActionsModel,
  | 'claimItemResult'
  | 'client'
  | 'captureTaskListRefresh'
  | 'setActionItem'
  | 'setError'
  | 'clearErrors'
  | 'setItems'
  | 'tryBeginMutation'
  | 'taskUiReady'
>

export function useMobileTasksMergeAndLinearStatusActions<
  Model extends useMobileTasksMergeAndLinearStatusActionsInput
>(model: Model) {
  const {
    claimItemResult,
    client,
    captureTaskListRefresh,
    setActionItem,
    setError,
    clearErrors,
    setItems,
    tryBeginMutation,
    taskUiReady
  } = model
  const mergeHostedReview = useCallback(
    async (
      item: Extract<TaskItem, { provider: 'github' }> | Extract<TaskItem, { provider: 'gitlab' }>,
      method: HostedReviewMergeMethod,
      expectedHeadSha: string | undefined
    ): Promise<void> => {
      if (!client) {
        return
      }
      if (item.provider === 'github' && item.source.type !== 'pr') {
        return
      }
      if (item.provider === 'gitlab' && item.source.type !== 'mr') {
        return
      }
      if (item.provider === 'github' && isGitHubPrMergeBlocked(item)) {
        setError(
          translate(
            'tasks.itemActions.githubMergeConflicts',
            'GitHub reports merge conflicts. Open in GitHub to continue.'
          ),
          item
        )
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const result = claimItemResult(item)
      try {
        const merged =
          item.provider === 'github'
            ? githubPullRequestMerge.interpret(
                await githubPullRequestMerge.request(
                  client,
                  {
                    repo: `id:${item.source.repoId}`,
                    prNumber: item.source.number,
                    prRepo: requireGitHubTaskTarget(item.source).repository,
                    method,
                    expectedHeadSha
                  },
                  { timeoutMs: 60_000 }
                )
              )
            : gitlabMergeRequestMerge.interpret(
                await gitlabMergeRequestMerge.request(
                  client,
                  {
                    repo: `id:${item.source.repoId}`,
                    iid: item.source.number,
                    method,
                    projectRef: item.source.projectRef,
                    expectedHeadSha
                  },
                  { timeoutMs: 60_000 }
                )
              )
        if (merged.ok === false) {
          throw new Error(
            merged.error ?? translate('tasks.itemActions.mergeFailed', 'Failed to merge')
          )
        }
        triggerSuccess()
        // A merge queue, or GitLab waiting for the pipeline, keeps it open for now.
        const scheduled =
          item.provider === 'github'
            ? item.source.mergeQueueRequired === true ||
              ('queued' in merged && merged.queued === true)
            : 'autoMerge' in merged && merged.autoMerge === true
        refreshList(scheduled ? undefined : item, item.provider, item)
        result.publishSuccess(scheduled ? null : 'merged')
      } catch (err) {
        if (!result.isSameHost()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.mergeFailed', 'Failed to merge'),
          item
        )
      } finally {
        finish()
      }
    },
    [claimItemResult, client, captureTaskListRefresh, tryBeginMutation]
  )

  const setLinearStatus = useCallback(
    async (item: Extract<TaskItem, { provider: 'linear' }>, state: LinearState): Promise<void> => {
      if (!client || !taskUiReady) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const result = claimItemResult(item)
      try {
        const reply = await linearIssueUpdate.request(client, {
          id: item.source.id,
          workspaceId: item.source.workspaceId,
          updates: { stateId: state.id }
        })
        const updated = linearIssueUpdate.interpret(reply)
        if (updated.ok === false) {
          throw new Error(updated.error)
        }
        const nextState = {
          name: state.name,
          type: state.type,
          color: state.color ?? item.source.state.color,
          position: state.position
        }
        setItems((current) =>
          current.map((entry) =>
            entry.provider === 'linear' && entry.source.id === item.source.id
              ? createLinearTask({ ...entry.source, state: nextState })
              : entry
          )
        )
        setActionItem((current) => {
          if (!current || current.provider !== 'linear' || current.source.id !== item.source.id) {
            return current
          }
          return {
            ...createLinearTask({ ...current.source, state: nextState }),
            statusBeforeEdit: item.updatedAt ? item.status : undefined
          }
        })
        refreshList(undefined, 'linear')
      } catch (err) {
        if (!result.isSameHost()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error && err.message
            ? err.message
            : translate(
                'tasks.itemActions.updateLinearIssueFailed',
                'Failed to update Linear issue'
              ),
          item
        )
      } finally {
        finish()
      }
    },
    [claimItemResult, client, captureTaskListRefresh, tryBeginMutation, taskUiReady]
  )
  return {
    ...model,
    mergeHostedReview,
    setLinearStatus
  }
}

export type MergeAndLinearStatusActionsModel = HostedCommentReviewActionsModel &
  ReturnType<typeof useMobileTasksMergeAndLinearStatusActions>
