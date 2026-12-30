import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import {
  githubTaskKey,
  requireGitHubTaskTarget,
  taskItemIdentity,
  taskItemResultKey
} from './github-task-identity'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import type { GitlabGithubStatusActionsModel } from './use-mobile-tasks-gitlab-github-status-actions'
import { scheduleMobileTaskCopyFeedbackReset } from '../screen/mobile-task-copy-feedback-timer'
import { useCallback, useMemo, useRef } from 'react'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  githubIssueCommentWrite,
  gitlabIssueCommentWrite,
  gitlabMergeRequestCommentWrite
} from './mobile-task-item-comment-operations'
import {
  isCommentSendUnconfirmed,
  useMobileTaskCommentSendOutcome
} from './use-mobile-task-comment-send-outcome'

type HostedCommentReviewActionsInput = Pick<
  GitlabGithubStatusActionsModel,
  | 'actionItem'
  | 'claimPublication'
  | 'client'
  | 'copiedLinkResetTimerRef'
  | 'detailPayload'
  | 'itemCommentDraft'
  | 'requestDetailRefresh'
  | 'tryBeginMutation'
  | 'setCopiedLinkKey'
  | 'setDetailPayload'
  | 'setError'
  | 'clearItemFailure'
  | 'clearErrors'
  | 'setItemCommentDraft'
>

export function useMobileTasksHostedCommentReviewActions<
  Model extends HostedCommentReviewActionsInput
>(model: Model) {
  // Use the native clipboard seam; iOS custom-scheme pages lack the secure context required by web clipboard APIs.
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const {
    claimPublication,
    client,
    copiedLinkResetTimerRef,
    itemCommentDraft,
    tryBeginMutation,
    setCopiedLinkKey,
    setDetailPayload,
    setError,
    clearItemFailure,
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
  const addHostedItemComment = useCallback(
    async (
      item: Extract<TaskItem, { provider: 'github' }> | Extract<TaskItem, { provider: 'gitlab' }>
    ): Promise<void> => {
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
        const written =
          item.provider === 'github'
            ? githubIssueCommentWrite.interpret(
                await githubIssueCommentWrite.request(
                  client,
                  {
                    repo: `id:${item.source.repoId}`,
                    number: item.source.number,
                    body,
                    type: item.source.type,
                    prRepo: requireGitHubTaskTarget(item.source).repository
                  },
                  { timeoutMs: 30_000 }
                )
              )
            : item.source.type === 'mr'
              ? gitlabMergeRequestCommentWrite.interpret(
                  await gitlabMergeRequestCommentWrite.request(
                    client,
                    {
                      repo: `id:${item.source.repoId}`,
                      iid: item.source.number,
                      body,
                      projectRef: item.source.projectRef
                    },
                    { timeoutMs: 30_000 }
                  )
                )
              : gitlabIssueCommentWrite.interpret(
                  await gitlabIssueCommentWrite.request(
                    client,
                    {
                      repo: `id:${item.source.repoId}`,
                      number: item.source.number,
                      body,
                      projectRef: item.source.projectRef
                    },
                    { timeoutMs: 30_000 }
                  )
                )
        if (written.ok === false) {
          throw new Error(
            written.error ??
              translate('tasks.itemActions.addCommentFailed', 'Failed to add comment')
          )
        }
        clearDraft()
        if (!isCurrent()) {
          refreshIfReopened(send)
          return
        }
        const comment: DetailComment = written.comment ?? {
          id: `local-${Date.now()}`,
          body,
          createdAt: new Date().toISOString(),
          author: 'You'
        }
        setDetailPayload((current) =>
          current &&
          ((item.provider === 'github' &&
            current.provider === 'github' &&
            current.targetKey === githubTaskKey(item.source)) ||
            (item.provider === 'gitlab' && current.provider === 'gitlab'))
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
            : translate('tasks.itemActions.addCommentFailed', 'Failed to add comment'),
          item
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, itemCommentDraft, setItemCommentDraft, tryBeginMutation]
  )

  const pendingCopies = useRef(new Map<string, symbol>())
  const copyActions = useMemo(() => {
    const copy =
      (fallback: () => string) =>
      async (key: string, value: string, item?: ActionableTaskItem): Promise<void> => {
        const target = item ? taskItemIdentity(item) : key
        const attempt = Symbol()
        pendingCopies.current.set(target, attempt)
        let failure: string | undefined
        try {
          await clipboard.writeText(value)
        } catch (err) {
          failure = err instanceof Error ? err.message : fallback()
        }
        if (pendingCopies.current.get(target) !== attempt) {
          return
        }
        pendingCopies.current.delete(target)
        if (failure !== undefined) {
          triggerError()
          setCopiedLinkKey((current) => (current === key ? null : current))
          setError(failure, item, 'copy')
          return
        }
        if (item) {
          clearItemFailure(taskItemResultKey(item), 'copy')
        }
        setCopiedLinkKey(key)
        scheduleMobileTaskCopyFeedbackReset(copiedLinkResetTimerRef, key, setCopiedLinkKey)
      }
    return {
      copyTaskLink: copy(() => t('tasks.itemActions.copyLinkFailed', 'Failed to copy link')),
      copyTextToClipboard: copy(() => t('tasks.itemActions.copyTextFailed', 'Failed to copy text'))
    }
  }, [clipboard, copiedLinkResetTimerRef, setCopiedLinkKey, setError, clearItemFailure, t])

  return {
    ...model,
    commentSendNotice,
    addHostedItemComment,
    ...copyActions
  }
}

export type HostedCommentReviewActionsModel = GitlabGithubStatusActionsModel &
  ReturnType<typeof useMobileTasksHostedCommentReviewActions>
