import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { requireGitHubTaskTarget, taskItemResultKey } from './github-task-identity'
import { updateRows } from './refreshed-hosted-task'
import { taskReference } from '../task-list/task-row-lines'
import type { HostedCommentReviewActionsModel } from './use-mobile-tasks-hosted-comment-review-actions'
import { useCallback, useRef, useState } from 'react'
import {
  githubPullRequestMerge,
  gitlabMergeRequestMerge,
  linearIssueUpdate
} from './mobile-task-item-state-operations'
import type { LinearState } from '../mobile-tasks-provider-detail-types'
import type { HostedReviewMergeMethod, TaskItem } from '../mobile-tasks-project-workspace-types'
import { isGitHubPrMergeBlocked } from './mobile-tasks-item-comments'
import { createLinearTask } from './mobile-tasks-item-mapping'

type LinearTask = Extract<TaskItem, { provider: 'linear' }>
type ShownLinearState = LinearState | LinearTask['source']['state']

function withLinearState(task: LinearTask, state: ShownLinearState): LinearTask {
  const { name, type, color = task.source.state.color, position } = state
  return createLinearTask({ ...task.source, state: { name, type, color, position } })
}

type useMobileTasksMergeAndLinearStatusActionsInput = Pick<
  HostedCommentReviewActionsModel,
  | 'claimItemResult'
  | 'client'
  | 'captureTaskListRefresh'
  | 'hydrateActionItem'
  | 'itemToast'
  | 'savingItems'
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
    hydrateActionItem,
    itemToast: { showActionToast },
    savingItems,
    setActionItem,
    setError,
    clearErrors,
    setItems,
    tryBeginMutation,
    taskUiReady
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
          item
        )
      } finally {
        setMergingItemKey(null)
        finish()
      }
    },
    [claimItemResult, client, captureTaskListRefresh, showActionToast, tryBeginMutation]
  )

  // The status each issue is on its way to; a newer pick goes out once the one before has landed.
  const statusWrites = useRef(new Map<string, LinearState>())
  const setLinearStatus = useCallback(
    async (item: LinearTask, state: LinearState): Promise<void> => {
      if (!client || !taskUiReady) {
        return
      }
      const { id, workspaceId } = item.source
      const show = (next: ShownLinearState) => {
        setItems((rows) =>
          updateRows(rows, (row) =>
            row.provider === 'linear' && row.source.id === id ? withLinearState(row, next) : row
          )
        )
        hydrateActionItem((current) =>
          current?.provider === 'linear' && current.source.id === id
            ? withLinearState(current, next)
            : current
        )
      }
      const isWriting = statusWrites.current.has(id)
      if (!isWriting && state.name === item.status) {
        return
      }
      show(state)
      statusWrites.current.set(id, state)
      if (isWriting) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const result = claimItemResult(item)
      const key = taskItemResultKey(item)
      savingItems.current.add(key)
      let saved: ShownLinearState = item.source.state
      try {
        for (let next = state; next !== saved; next = statusWrites.current.get(id) ?? next) {
          const reply = await linearIssueUpdate.request(client, {
            id,
            workspaceId,
            updates: { stateId: next.id }
          })
          const updated = linearIssueUpdate.interpret(reply)
          if (updated.ok === false) {
            throw new Error(updated.error)
          }
          saved = next
        }
        // A list read that landed meanwhile brought the old status back.
        show(saved)
        setActionItem((current) =>
          current?.provider === 'linear' && current.source.id === id
            ? { ...current, statusBeforeEdit: item.updatedAt ? item.status : undefined }
            : current
        )
        refreshList(undefined, 'linear')
      } catch (err) {
        show(saved)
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
        statusWrites.current.delete(id)
        savingItems.current.delete(key)
      }
    },
    [
      captureTaskListRefresh,
      claimItemResult,
      clearErrors,
      client,
      hydrateActionItem,
      savingItems,
      setActionItem,
      setError,
      setItems,
      taskUiReady
    ]
  )
  return {
    ...model,
    mergeHostedReview,
    mergingItemKey,
    setLinearStatus
  }
}

export type MergeAndLinearStatusActionsModel = HostedCommentReviewActionsModel &
  ReturnType<typeof useMobileTasksMergeAndLinearStatusActions>
