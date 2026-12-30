import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import type { MergeAndLinearStatusActionsModel } from '../../item-detail/use-mobile-tasks-merge-and-linear-status-actions'
import { useCallback } from 'react'
import type { DetailComment } from '../../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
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
    | 'itemCommentDraft'
    | 'requestDetailRefresh'
    | 'tryBeginMutation'
    | 'setItemDetail'
    | 'setError'
    | 'clearErrors'
    | 'setItemCommentDraft'
  >
>(model: Model) {
  const {
    claimPublication,
    client,
    itemCommentDraft,
    tryBeginMutation,
    setItemDetail,
    setError,
    clearErrors,
    setItemCommentDraft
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
      const body = itemCommentDraft.trim()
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
        setItemCommentDraft((current) => (current.trim() === body ? '' : current))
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
        setItemDetail(
          item,
          (kept) =>
            kept && { ...kept, comments: [...kept.comments, { ...comment, savedAt: Date.now() }] }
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
    [claimPublication, client, itemCommentDraft, setItemCommentDraft, tryBeginMutation]
  )

  return {
    ...model,
    commentSendNotice: commentSendNotice ?? model.commentSendNotice,
    addLinearComment
  }
}

export type LinearItemActionsModel = MergeAndLinearStatusActionsModel &
  ReturnType<typeof useMobileTasksLinearItemActions>
