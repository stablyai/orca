import { useCallback, useRef } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import { taskItemResultKey } from '../../item-detail/github-task-identity'
import { linearIssueUpdate } from '../../item-detail/mobile-task-item-state-operations'
import { createLinearTask } from '../../item-detail/mobile-tasks-item-mapping'
import { updateRows } from '../../item-detail/refreshed-hosted-task'
import type { HostedCommentReviewActionsModel } from '../../item-detail/use-mobile-tasks-hosted-comment-review-actions'
import type { LinearState } from '../../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'

type LinearTask = Extract<TaskItem, { provider: 'linear' }>
type ShownLinearState = LinearState | LinearTask['source']['state']

function withLinearState(task: LinearTask, state: ShownLinearState): LinearTask {
  const { name, type, color = task.source.state.color, position } = state
  return createLinearTask({ ...task.source, state: { name, type, color, position } })
}

export type LinearStatusChangeModel = Pick<
  HostedCommentReviewActionsModel,
  | 'captureTaskListRefresh'
  | 'claimItemResult'
  | 'clearErrors'
  | 'client'
  | 'hydrateActionItem'
  | 'savingItems'
  | 'setActionItem'
  | 'setError'
  | 'setItems'
  | 'taskUiReady'
>

/** Changes an issue's status on the page and in the list at once, and puts it back if that fails. */
export function useLinearStatusChange({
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
}: LinearStatusChangeModel) {
  // The status each issue is on its way to; a newer pick goes out once the one before has landed.
  const statusWrites = useRef(new Map<string, LinearState>())
  return useCallback(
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
          item,
          undefined,
          statusWrites.current.get(id)?.name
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
}
