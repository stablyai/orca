import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { requireGitHubTaskTarget, taskItemResultKey } from './github-task-identity'
import { taskReference } from '../task-list/task-row-lines'
import type { HostedCommentReviewActionsModel } from './use-mobile-tasks-hosted-comment-review-actions'
import { useCallback, useState } from 'react'
import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '#shared/git/commands/git-write-rpc-timeout'
import { GITLAB_MERGE_RPC_TIMEOUT_MS } from '#shared/gitlab/gitlab-merge-rpc-timeout'
import {
  githubPullRequestMerge,
  gitlabMergeRequestMerge
} from './mobile-task-item-state-operations'
import type { HostedReviewMergeMethod, TaskItem } from '../mobile-tasks-project-workspace-types'
import { isGitHubPrMergeBlocked } from './mobile-tasks-item-comments'
import { withHostedItemState } from './mobile-tasks-item-mapping'
import {
  useLinearStatusChange,
  type LinearStatusChangeModel
} from '../providers/linear/use-linear-status-change'

type useMobileTasksMergeAndLinearStatusActionsInput = LinearStatusChangeModel &
  Pick<HostedCommentReviewActionsModel, 'itemToast' | 'tryBeginMutation'>

export function useMobileTasksMergeAndLinearStatusActions<
  Model extends useMobileTasksMergeAndLinearStatusActionsInput
>(model: Model) {
  const {
    claimItemResult,
    client,
    captureTaskListRefresh,
    itemToast: { showActionToast },
    setError,
    clearErrors,
    tryBeginMutation
  } = model
  const [mergingItemKey, setMergingItemKey] = useState<string | null>(null)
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
      setMergingItemKey(taskItemResultKey(item))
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
                  { timeoutMs: 60_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
                )
              )
            : gitlabMergeRequestMerge.interpret(
                await gitlabMergeRequestMerge.request(
                  client,
                  {
                    repo: `id:${item.source.repoId}`,
                    iid: item.source.number,
                    method,
                    methodChosen: true,
                    projectRef: item.source.projectRef,
                    expectedHeadSha
                  },
                  { timeoutMs: GITLAB_MERGE_RPC_TIMEOUT_MS }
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
        if (!result.isSameHost()) {
          return
        }
        result.publishSuccess(scheduled ? null : 'merged')
        const name = { item: taskReference(item) }
        showActionToast(
          scheduled
            ? translate('tasks.itemActions.mergeScheduled', '{{item}} will merge when ready', name)
            : translate('tasks.itemActions.merged', 'Merged {{item}}', name)
        )
      } catch (err) {
        if (!result.isSameHost()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.mergeFailed', 'Failed to merge'),
          item,
          undefined,
          withHostedItemState(item, 'merged').status
        )
      } finally {
        setMergingItemKey(null)
        finish()
      }
    },
    [claimItemResult, client, captureTaskListRefresh, showActionToast, tryBeginMutation]
  )

  const setLinearStatus = useLinearStatusChange(model)
  return {
    ...model,
    mergeHostedReview,
    mergingItemKey,
    setLinearStatus
  }
}

export type MergeAndLinearStatusActionsModel = HostedCommentReviewActionsModel &
  ReturnType<typeof useMobileTasksMergeAndLinearStatusActions>
