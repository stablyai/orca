import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { githubTaskKey, requireGitHubTaskTarget } from './github-task-identity'
import type { GithubCheckFileActionsModel } from './use-mobile-tasks-github-check-file-actions'
import { useCallback } from 'react'
import {
  githubIssueCommentWrite,
  githubReviewCommentReplyWrite
} from './mobile-task-item-comment-operations'
import {
  githubPullRequestMerge,
  gitlabMergeRequestMerge,
  linearIssueUpdate
} from './mobile-task-item-state-operations'
import type { DetailComment, LinearState } from '../mobile-tasks-provider-detail-types'
import type { HostedReviewMergeMethod, TaskItem } from '../mobile-tasks-project-workspace-types'
import { commentAuthor, isGitHubPrMergeBlocked } from './mobile-tasks-item-comments'
import { createLinearTask } from './mobile-tasks-item-mapping'
import {
  type CommentDraftSlot,
  isCommentSendUnconfirmed,
  useMobileTaskCommentSendOutcome
} from './use-mobile-task-comment-send-outcome'
import { deleteDraftIfUnchanged } from './task-draft-rows'

export type useMobileTasksGithubReplyMergeActionsInput = Pick<
  GithubCheckFileActionsModel,
  | 'claimItemResult'
  | 'claimPublication'
  | 'actionItem'
  | 'detailPayload'
  | 'client'
  | 'itemReplyDrafts'
  | 'captureTaskListRefresh'
  | 'requestDetailRefresh'
  | 'setActionItem'
  | 'setDetailPayload'
  | 'setError'
  | 'clearErrors'
  | 'setItemReplyDrafts'
  | 'setItems'
  | 'tryBeginMutation'
  | 'taskUiReady'
>

export function useMobileTasksGithubReplyMergeActions<
  Model extends useMobileTasksGithubReplyMergeActionsInput
>(model: Model) {
  const {
    claimItemResult,
    claimPublication,
    client,
    itemReplyDrafts,
    captureTaskListRefresh,
    setActionItem,
    setDetailPayload,
    setError,
    clearErrors,
    setItemReplyDrafts,
    setItems,
    tryBeginMutation,
    taskUiReady
  } = model
  const {
    commentSendNotice,
    beginCommentSend,
    holdUnconfirmedCommentSend,
    refreshIfReopened,
    noteCommentNotSent
  } = useMobileTaskCommentSendOutcome(model)
  const replyToGitHubComment = useCallback(
    async (
      item: Extract<TaskItem, { provider: 'github' }>,
      comment: DetailComment
    ): Promise<void> => {
      if (!client) {
        return
      }
      const key = String(comment.id)
      const body = (itemReplyDrafts[key] ?? '').trim()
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
      const slot: CommentDraftSlot = `reply:${key}`
      const clearDraft = () =>
        setItemReplyDrafts((current) => deleteDraftIfUnchanged(current, key, body))
      const reviewAnchor =
        item.source.type === 'pr' &&
        comment.path &&
        typeof comment.line === 'number' &&
        typeof comment.id === 'number'
          ? { path: comment.path, line: comment.line, commentId: comment.id }
          : null
      // Without a review anchor the reply posts as an issue comment that mentions the author.
      const postedBody = reviewAnchor ? body : `@${commentAuthor(comment)} ${body}`
      try {
        const replyResult = reviewAnchor
          ? githubReviewCommentReplyWrite.interpret(
              await githubReviewCommentReplyWrite.request(
                client,
                {
                  repo: `id:${item.source.repoId}`,
                  prNumber: item.source.number,
                  prRepo: requireGitHubTaskTarget(item.source).repository,
                  commentId: reviewAnchor.commentId,
                  body,
                  threadId: comment.threadId,
                  path: reviewAnchor.path,
                  line: reviewAnchor.line
                },
                { timeoutMs: 30_000 }
              )
            )
          : githubIssueCommentWrite.interpret(
              await githubIssueCommentWrite.request(
                client,
                {
                  repo: `id:${item.source.repoId}`,
                  number: item.source.number,
                  body: postedBody,
                  type: item.source.type,
                  prRepo: requireGitHubTaskTarget(item.source).repository
                },
                { timeoutMs: 30_000 }
              )
            )
        if (replyResult.ok === false) {
          throw new Error(
            replyResult.error ?? translate('tasks.itemActions.replyFailed', 'Failed to reply')
          )
        }
        clearDraft()
        if (!isCurrent()) {
          refreshIfReopened(send)
          return
        }
        const reply: DetailComment = replyResult.comment ?? {
          id: `local-${Date.now()}`,
          body,
          createdAt: new Date().toISOString(),
          author: 'You',
          path: comment.path,
          line: comment.line,
          threadId: comment.threadId
        }
        setDetailPayload((current) =>
          current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
            ? { ...current, comments: [...current.comments, reply] }
            : current
        )
      } catch (err) {
        if (isCommentSendUnconfirmed(err)) {
          holdUnconfirmedCommentSend(send, slot, postedBody, clearDraft)
        } else if (!isCurrent()) {
          noteCommentNotSent(send, slot)
        }
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.replyFailed', 'Failed to reply'),
          item
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, itemReplyDrafts, tryBeginMutation]
  )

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
    replySendNotice: commentSendNotice,
    replyToGitHubComment,
    mergeHostedReview,
    setLinearStatus
  }
}

export type GithubReplyMergeActionsModel = GithubCheckFileActionsModel &
  ReturnType<typeof useMobileTasksGithubReplyMergeActions>
