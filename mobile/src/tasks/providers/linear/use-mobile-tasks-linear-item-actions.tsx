import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import type { MergeAndLinearStatusActionsModel } from '../../item-detail/use-mobile-tasks-merge-and-linear-status-actions'
import { useCallback } from 'react'
import type { DetailComment, LinearIssueChild } from '../../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { createLinearTask } from '../../item-detail/mobile-tasks-item-mapping'
import { linearIssueRead } from '../../item-detail/mobile-task-item-detail-operations'
import { linearIssueCommentWrite } from '../../item-detail/mobile-task-item-comment-operations'
import {
  isCommentSendUnconfirmed,
  useMobileTaskCommentSendOutcome
} from '../../item-detail/use-mobile-task-comment-send-outcome'

export function useMobileTasksLinearItemActions<
  Model extends Pick<
    MergeAndLinearStatusActionsModel,
    | 'actionItem'
    | 'claimPublication'
    | 'client'
    | 'commentSendNotice'
    | 'detailPayload'
    | 'claimItemResult'
    | 'linearCommentDraft'
    | 'requestDetailRefresh'
    | 'tryBeginMutation'
    | 'setActionItem'
    | 'setDetailPayload'
    | 'setError'
    | 'clearErrors'
    | 'setLinearCommentDraft'
  >
>(model: Model) {
  const {
    claimPublication,
    client,
    claimItemResult,
    linearCommentDraft,
    tryBeginMutation,
    setActionItem,
    setDetailPayload,
    setError,
    clearErrors,
    setLinearCommentDraft
  } = model
  const {
    commentSendNotice,
    beginCommentSend,
    holdUnconfirmedCommentSend,
    refreshIfReopened,
    noteCommentNotSent
  } = useMobileTaskCommentSendOutcome(model)
  const addLinearComment = useCallback(
    async (item: Extract<TaskItem, { provider: 'linear' }>): Promise<void> => {
      if (!client) {
        return
      }
      const body = linearCommentDraft.trim()
      if (!body) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      clearErrors(item)
      const send = beginCommentSend(item)
      const isCurrent = claimPublication(item)
      const clearDraft = () =>
        setLinearCommentDraft((current) => (current.trim() === body ? '' : current))
      try {
        const reply = await linearIssueCommentWrite.request(
          client,
          {
            issueId: item.source.id,
            workspaceId: item.source.workspaceId,
            body
          },
          { timeoutMs: 30_000 }
        )
        const result = linearIssueCommentWrite.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ?? translate('tasks.itemActions.addCommentFailed', 'Failed to add comment')
          )
        }
        clearDraft()
        if (!isCurrent()) {
          refreshIfReopened(send)
          return
        }
        const comment: DetailComment = {
          id: result.id ?? `local-${Date.now()}`,
          body,
          createdAt: new Date().toISOString(),
          user: { displayName: 'You' }
        }
        setDetailPayload((current) =>
          current?.provider === 'linear'
            ? { ...current, comments: [...current.comments, comment] }
            : current
        )
      } catch (err) {
        if (isCommentSendUnconfirmed(err)) {
          holdUnconfirmedCommentSend(send, body, clearDraft)
        } else if (!isCurrent()) {
          noteCommentNotSent(send)
        }
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.addLinearCommentFailed', 'Failed to add Linear comment'),
          item
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, linearCommentDraft, setLinearCommentDraft, tryBeginMutation]
  )

  const openLinearSubIssue = useCallback(
    async (
      child: LinearIssueChild,
      parent: Extract<TaskItem, { provider: 'linear' }>
    ): Promise<void> => {
      if (!client) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      clearErrors(parent)
      const isCurrent = claimPublication(parent)
      const result = claimItemResult(parent)
      try {
        const reply = await linearIssueRead.request(
          client,
          { id: child.id, workspaceId: parent.source.workspaceId },
          { timeoutMs: 30_000 }
        )
        const issue = linearIssueRead.interpret(reply)
        if (!issue) {
          throw new Error(
            translate('tasks.itemActions.linearSubIssueNotFound', 'Sub-issue not found')
          )
        }
        const opened = createLinearTask(issue) as Extract<TaskItem, { provider: 'linear' }>
        // Back out of the parent while this read ran must not open a page, even once it is reopened.
        if (isCurrent()) {
          setActionItem(opened)
        }
      } catch (err) {
        if (!result.isSameHost()) {
          return
        }
        setError(
          err instanceof Error
            ? err.message
            : translate(
                'tasks.itemActions.loadLinearSubIssueFailed',
                'Failed to load Linear sub-issue'
              ),
          parent
        )
      } finally {
        finish()
      }
    },
    [claimItemResult, claimPublication, client, tryBeginMutation]
  )

  return {
    ...model,
    commentSendNotice: commentSendNotice ?? model.commentSendNotice,
    addLinearComment,
    openLinearSubIssue
  }
}

export type LinearItemActionsModel = MergeAndLinearStatusActionsModel &
  ReturnType<typeof useMobileTasksLinearItemActions>
