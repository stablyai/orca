import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import type { GithubReplyMergeActionsModel } from '../../item-detail/use-mobile-tasks-github-reply-merge-actions'
import { useCallback, useLayoutEffect, useRef } from 'react'
import type { DetailComment, LinearIssueChild } from '../../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { createLinearTask } from '../../item-detail/mobile-tasks-item-mapping'
import { linearIssueRead } from '../../item-detail/mobile-task-item-detail-operations'
import { linearIssueCommentWrite } from '../../item-detail/mobile-task-item-comment-operations'
import { linearIssueCreate } from '../../item-detail/mobile-task-item-state-operations'
import {
  isCommentSendUnconfirmed,
  useMobileTaskCommentSendOutcome
} from '../../item-detail/use-mobile-task-comment-send-outcome'

export function useMobileTasksLinearItemActions<
  Model extends Pick<
    GithubReplyMergeActionsModel,
    | 'actionItem'
    | 'claimPublication'
    | 'client'
    | 'commentSendNotice'
    | 'detailPayload'
    | 'invalidateTaskStreams'
    | 'claimItemResult'
    | 'linearCommentDraft'
    | 'linearSubIssueTitle'
    | 'requestDetailRefresh'
    | 'tryBeginMutation'
    | 'setActionItem'
    | 'setDetailPayload'
    | 'setError'
    | 'clearErrors'
    | 'setLinearCommentDraft'
    | 'setLinearSubIssueTitle'
  > &
    Partial<
      Pick<
        GithubReplyMergeActionsModel,
        'clientRef' | 'loadTasks' | 'provider' | 'refreshTaskStreams' | 'tasksView'
      >
    >
>(model: Model) {
  const {
    claimPublication,
    client,
    clientRef,
    invalidateTaskStreams,
    claimItemResult,
    linearCommentDraft,
    linearSubIssueTitle,
    loadTasks,
    provider,
    refreshTaskStreams,
    tasksView,
    tryBeginMutation,
    setActionItem,
    setDetailPayload,
    setError,
    clearErrors,
    setLinearCommentDraft,
    setLinearSubIssueTitle
  } = model
  const activeLinearBoardReloadRef = useRef<
    ((options?: { silent?: boolean; joinStreams?: boolean }) => Promise<void>) | null
  >(null)
  useLayoutEffect(() => {
    activeLinearBoardReloadRef.current =
      tasksView === 'board' && provider === 'linear' ? (loadTasks ?? null) : null
    return () => {
      activeLinearBoardReloadRef.current = null
    }
  }, [loadTasks, provider, tasksView])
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
          holdUnconfirmedCommentSend(send, 'comment', body, clearDraft)
        } else if (!isCurrent()) {
          noteCommentNotSent(send, 'comment')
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

  const createLinearSubIssue = useCallback(
    async (item: Extract<TaskItem, { provider: 'linear' }>): Promise<void> => {
      if (!client) {
        return
      }
      const title = linearSubIssueTitle.trim()
      if (!title) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const generation = client.getGeneration?.()
      clearErrors(item)
      try {
        const reply = await linearIssueCreate.request(
          client,
          {
            teamId: item.source.team.id,
            title,
            workspaceId: item.source.workspaceId,
            parentIssueId: item.source.id,
            projectId: item.source.project?.id ?? null
          },
          { timeoutMs: 30_000 }
        )
        const result = linearIssueCreate.interpret(reply)
        if (result.ok === false || !result.id || !result.identifier) {
          throw new Error(
            result.error ??
              translate('tasks.itemActions.createSubIssueFailed', 'Failed to create sub-issue')
          )
        }
        const child: LinearIssueChild = {
          id: result.id,
          identifier: result.identifier,
          title: result.title ?? title,
          url: result.url ?? ''
        }
        setLinearSubIssueTitle('')
        const sameConnection =
          (!clientRef || clientRef.current === client) && client.getGeneration?.() === generation
        invalidateTaskStreams?.({ provider: 'linear', activeConnection: sameConnection })
        if (sameConnection) {
          const reloadLinearBoard = activeLinearBoardReloadRef.current
          if (reloadLinearBoard) {
            void reloadLinearBoard({ silent: true, joinStreams: true })
          } else {
            void refreshTaskStreams?.({ join: true })
          }
        }
        setDetailPayload((current) =>
          current?.provider === 'linear'
            ? {
                ...current,
                children: current.children.some((entry) => entry.id === child.id)
                  ? current.children
                  : [...current.children, child]
              }
            : current
        )
      } catch (err) {
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate(
                'tasks.itemActions.createLinearSubIssueFailed',
                'Failed to create Linear sub-issue'
              ),
          item
        )
      } finally {
        finish()
      }
    },
    [
      client,
      clientRef,
      invalidateTaskStreams,
      linearSubIssueTitle,
      refreshTaskStreams,
      tryBeginMutation
    ]
  )
  return {
    ...model,
    commentSendNotice: commentSendNotice ?? model.commentSendNotice,
    addLinearComment,
    openLinearSubIssue,
    createLinearSubIssue
  }
}

export type LinearItemActionsModel = GithubReplyMergeActionsModel &
  ReturnType<typeof useMobileTasksLinearItemActions>
