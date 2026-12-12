import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { refreshMobileTaskPRChecks } from '../hosted-review/mobile-task-pr-check-refresh'
import { githubTaskKey, sameGitHubTask, requireGitHubTaskTarget } from './github-task-identity'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import type { HostedMetadataActionsModel } from './use-mobile-tasks-hosted-metadata-actions'
import { scheduleMobileTaskCopyFeedbackReset } from '../screen/mobile-task-copy-feedback-timer'
import { useCallback } from 'react'
import type { DetailComment, GitHubAssignableUser } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { splitReviewerList } from './mobile-tasks-reviewer-linear'
import {
  githubIssueCommentWrite,
  gitlabIssueCommentWrite,
  gitlabMergeRequestCommentWrite
} from './mobile-task-item-comment-operations'
import { githubReviewerRequest } from './mobile-task-item-state-operations'
import { writeGiteaComment } from '../providers/gitea/mobile-gitea-item-writes'
import {
  isCommentSendUnconfirmed,
  useMobileTaskCommentSendOutcome
} from './use-mobile-task-comment-send-outcome'

export type HostedCommentReviewActionsInput = Pick<
  HostedMetadataActionsModel,
  | 'actionItem'
  | 'claimPublication'
  | 'client'
  | 'copiedLinkResetTimerRef'
  | 'detailPayload'
  | 'itemCommentDraft'
  | 'itemReviewersDraft'
  | 'requestDetailRefresh'
  | 'tryBeginMutation'
  | 'setActionItem'
  | 'setCopiedLinkKey'
  | 'setDetailPayload'
  | 'setError'
  | 'setItemCommentDraft'
  | 'setItemReviewersDraft'
  | 'setItems'
>

export function useMobileTasksHostedCommentReviewActions<
  Model extends HostedCommentReviewActionsInput
>(model: Model) {
  // Use the native clipboard seam; iOS custom-scheme pages lack the secure context required by web clipboard APIs.
  const clipboard = useClipboardWriter()
  const {
    claimPublication,
    client,
    copiedLinkResetTimerRef,
    detailPayload,
    itemCommentDraft,
    itemReviewersDraft,
    tryBeginMutation,
    setActionItem,
    setCopiedLinkKey,
    setDetailPayload,
    setError,
    setItemCommentDraft,
    setItemReviewersDraft,
    setItems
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
      item:
        | Extract<TaskItem, { provider: 'github' }>
        | Extract<TaskItem, { provider: 'gitlab' }>
        | Extract<TaskItem, { provider: 'gitea' }>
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
      setError('')
      const send = beginCommentSend(item)
      const isCurrent = claimPublication(item)
      const clearDraft = () =>
        setItemCommentDraft((current) => (current.trim() === body ? '' : current))
      try {
        if (item.provider === 'gitea') {
          await writeGiteaComment(client, item, body)
        }
        const written: { ok?: boolean; error?: string; comment?: DetailComment } =
          item.provider === 'gitea'
            ? { ok: true }
            : item.provider === 'github'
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
            (item.provider === 'gitlab' && current.provider === 'gitlab') ||
            (item.provider === 'gitea' &&
              current.provider === 'gitea' &&
              current.targetKey === item.key))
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
            : translate('tasks.itemActions.addCommentFailed', 'Failed to add comment')
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, itemCommentDraft, setItemCommentDraft, tryBeginMutation]
  )

  const copyTaskLink = useCallback(
    async (key: string, url: string): Promise<void> => {
      try {
        await clipboard.writeText(url)
        setCopiedLinkKey(key)
        scheduleMobileTaskCopyFeedbackReset(copiedLinkResetTimerRef, key, setCopiedLinkKey)
      } catch (err) {
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.copyLinkFailed', 'Failed to copy link')
        )
      }
    },
    [clipboard]
  )

  const copyTextToClipboard = useCallback(
    async (key: string, value: string): Promise<void> => {
      try {
        await clipboard.writeText(value)
        setCopiedLinkKey(key)
        scheduleMobileTaskCopyFeedbackReset(copiedLinkResetTimerRef, key, setCopiedLinkKey)
      } catch (err) {
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.copyTextFailed', 'Failed to copy text')
        )
      }
    },
    [clipboard]
  )

  const requestGitHubReviewers = useCallback(
    async (item: Extract<TaskItem, { provider: 'github' }>, logins?: string[]): Promise<void> => {
      if (!client || item.source.type !== 'pr') {
        return
      }
      const reviewers = logins ?? splitReviewerList(itemReviewersDraft)
      if (reviewers.length === 0) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      setError('')
      const isCurrent = claimPublication(item)
      try {
        const reply = await githubReviewerRequest.request(
          client,
          {
            repo: `id:${item.source.repoId}`,
            prNumber: item.source.number,
            prRepo: requireGitHubTaskTarget(item.source).repository,
            reviewers
          },
          { timeoutMs: 30_000 }
        )
        const result = githubReviewerRequest.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate('tasks.itemActions.requestReviewersFailed', 'Failed to request reviewers')
          )
        }
        if (!isCurrent()) {
          return
        }
        const nextReviewRequests = (() => {
          const byLogin = new Map<string, GitHubAssignableUser>()
          for (const reviewer of detailPayload?.provider === 'github'
            ? detailPayload.reviewRequests
            : (item.source.reviewRequests ?? [])) {
            const login = reviewer.login.trim()
            if (login) {
              byLogin.set(login.toLowerCase(), reviewer)
            }
          }
          for (const login of reviewers) {
            const normalized = login.trim().replace(/^@/, '')
            if (normalized && !byLogin.has(normalized.toLowerCase())) {
              byLogin.set(normalized.toLowerCase(), {
                login: normalized,
                name: null,
                avatarUrl: null
              })
            }
          }
          return Array.from(byLogin.values())
        })()
        setActionItem((current) =>
          sameGitHubTask(current, item)
            ? {
                ...current,
                source: { ...current.source, reviewRequests: nextReviewRequests }
              }
            : current
        )
        setItems((current) =>
          current.map((candidate) =>
            sameGitHubTask(candidate, item)
              ? {
                  ...candidate,
                  source: { ...candidate.source, reviewRequests: nextReviewRequests }
                }
              : candidate
          )
        )
        setDetailPayload((current) =>
          current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
            ? { ...current, reviewRequests: nextReviewRequests }
            : current
        )
        if (!logins) {
          setItemReviewersDraft('')
        }
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.requestReviewersFailed', 'Failed to request reviewers')
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, detailPayload, itemReviewersDraft, tryBeginMutation]
  )

  return {
    ...model,
    commentSendNotice,
    addHostedItemComment,
    copyTaskLink,
    copyTextToClipboard,
    requestGitHubReviewers,
    refreshGitHubChecks: (item: Extract<TaskItem, { provider: 'github' }>) =>
      refreshMobileTaskPRChecks(model, item)
  }
}

export type HostedCommentReviewActionsModel = HostedMetadataActionsModel &
  ReturnType<typeof useMobileTasksHostedCommentReviewActions>
