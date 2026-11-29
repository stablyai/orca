import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import {
  requireGitHubTaskTarget,
  taskItemIdentity,
  taskItemResultKey
} from './github-task-identity'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import type { GitlabGithubStatusActionsModel } from './use-mobile-tasks-gitlab-github-status-actions'
import { scheduleMobileTaskCopyFeedbackReset } from '../screen/mobile-task-copy-feedback-timer'
import { useCallback, useMemo, useRef } from 'react'
import type { ActionableTaskItem, HostedReviewItem } from '../mobile-tasks-project-workspace-types'
import {
  githubIssueCommentWrite,
  gitlabIssueCommentWrite,
  gitlabMergeRequestCommentWrite
} from './mobile-task-item-comment-operations'
import { useMobileTaskCommentSend } from './use-mobile-task-comment-send-outcome'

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
  | 'setItemDetail'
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
  const { client, copiedLinkResetTimerRef, setCopiedLinkKey, setError, clearItemFailure } = model
  const commentSend = useMobileTaskCommentSend(model)
  const { sendComment } = commentSend
  const addHostedItemComment = useCallback(
    async (item: HostedReviewItem): Promise<void> => {
      if (!client) {
        return
      }
      const repo = `id:${item.source.repoId}`
      const options = { timeoutMs: 30_000 }
      await sendComment(item, async (body) => {
        const written =
          item.provider === 'github'
            ? githubIssueCommentWrite.interpret(
                await githubIssueCommentWrite.request(
                  client,
                  {
                    repo,
                    number: item.source.number,
                    body,
                    type: item.source.type,
                    prRepo: requireGitHubTaskTarget(item.source).repository
                  },
                  options
                )
              )
            : item.source.type === 'mr'
              ? gitlabMergeRequestCommentWrite.interpret(
                  await gitlabMergeRequestCommentWrite.request(
                    client,
                    { repo, iid: item.source.number, body, projectRef: item.source.projectRef },
                    options
                  )
                )
              : gitlabIssueCommentWrite.interpret(
                  await gitlabIssueCommentWrite.request(
                    client,
                    { repo, number: item.source.number, body, projectRef: item.source.projectRef },
                    options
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
        return written.comment
      })
    },
    [client, sendComment]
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
    ...commentSend,
    addHostedItemComment,
    ...copyActions
  }
}

export type HostedCommentReviewActionsModel = GitlabGithubStatusActionsModel &
  ReturnType<typeof useMobileTasksHostedCommentReviewActions>
