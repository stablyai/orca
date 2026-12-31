import { translate } from '../../../i18n/mobile-i18n'
import type { MergeAndLinearStatusActionsModel } from '../../item-detail/use-mobile-tasks-merge-and-linear-status-actions'
import { useCallback } from 'react'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { linearIssueCommentWrite } from '../../item-detail/mobile-task-item-comment-operations'

export function useMobileTasksLinearItemActions<
  Model extends Pick<MergeAndLinearStatusActionsModel, 'client' | 'sendComment'>
>(model: Model) {
  const { client, sendComment } = model
  const addLinearComment = useCallback(
    async (item: Extract<TaskItem, { provider: 'linear' }>): Promise<void> => {
      if (!client) {
        return
      }
      await sendComment(item, async (body) => {
        const reply = await linearIssueCommentWrite.request(
          client,
          { issueId: item.source.id, workspaceId: item.source.workspaceId, body },
          { timeoutMs: 30_000 }
        )
        const result = linearIssueCommentWrite.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ?? translate('tasks.itemActions.addCommentFailed', 'Failed to add comment')
          )
        }
        return result.id === undefined ? undefined : { id: result.id }
      })
    },
    [client, sendComment]
  )

  return { ...model, addLinearComment }
}

export type LinearItemActionsModel = MergeAndLinearStatusActionsModel &
  ReturnType<typeof useMobileTasksLinearItemActions>
