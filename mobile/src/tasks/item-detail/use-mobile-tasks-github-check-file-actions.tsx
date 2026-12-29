import { useCallback } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { githubTaskKey, requireGitHubTaskTarget } from './github-task-identity'
import type { HostedCommentReviewActionsModel } from './use-mobile-tasks-hosted-comment-review-actions'
import {
  githubPullRequestChecksRerun,
  githubPullRequestFileContentsRead,
  githubPullRequestFileViewedWrite
} from './mobile-task-item-state-operations'
import {
  githubReviewCommentWrite,
  githubReviewThreadResolve
} from './mobile-task-item-comment-operations'
import type {
  DetailComment,
  DetailPayload,
  GitHubDetailFile
} from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { deleteDraftIfUnchanged } from './task-draft-rows'

type GitHubTaskItem = Extract<TaskItem, { provider: 'github' }>

const rerunChecksFailed = (): string =>
  translate('tasks.itemActions.rerunChecksFailed', 'Failed to rerun checks')
const addReviewCommentFailed = (): string =>
  translate('tasks.itemActions.addReviewCommentFailed', 'Failed to add review comment')
const updateReviewThreadFailed = (): string =>
  translate('tasks.itemActions.updateReviewThreadFailed', 'Failed to update review thread')
const errorMessageOr = (err: unknown, fallback: () => string): string =>
  err instanceof Error ? err.message : fallback()

export type useMobileTasksGithubCheckFileActionsInput = Pick<
  HostedCommentReviewActionsModel,
  | 'claimPublication'
  | 'actionItem'
  | 'detailPayload'
  | 'client'
  | 'expandedPrFilePath'
  | 'prFileCommentDrafts'
  | 'prFileContents'
  | 'setDetailPayload'
  | 'setDetailRefreshSeq'
  | 'setError'
  | 'clearErrors'
  | 'setExpandedPrFilePath'
  | 'tryBeginMutation'
  | 'setPrFileCommentDrafts'
  | 'setPrFileContents'
  | 'beginFileLoad'
>

export function useMobileTasksGithubCheckFileActions<
  Model extends useMobileTasksGithubCheckFileActionsInput
>(model: Model) {
  const {
    claimPublication,
    client,
    detailPayload,
    expandedPrFilePath,
    prFileCommentDrafts,
    prFileContents,
    setDetailPayload,
    setDetailRefreshSeq,
    setError,
    clearErrors,
    setExpandedPrFilePath,
    tryBeginMutation,
    setPrFileCommentDrafts,
    setPrFileContents,
    beginFileLoad
  } = model
  const rerunGitHubChecks = async (item: GitHubTaskItem, failedOnly: boolean): Promise<void> => {
    if (!client || item.source.type !== 'pr') {
      return
    }
    const finish = tryBeginMutation()
    if (!finish) {
      return
    }
    clearErrors(item)
    const isCurrent = claimPublication(item, detailPayload)
    try {
      const reply = await githubPullRequestChecksRerun.request(
        client,
        {
          repo: `id:${item.source.repoId}`,
          prNumber: item.source.number,
          prRepo: requireGitHubTaskTarget(item.source).repository,
          headSha: detailPayload?.provider === 'github' ? detailPayload.headSha : undefined,
          failedOnly
        },
        { timeoutMs: 60_000 }
      )
      const result = githubPullRequestChecksRerun.interpret(reply)
      if (result.ok === false) {
        throw new Error(result.error ?? rerunChecksFailed())
      }
      if (!isCurrent()) {
        return
      }
      setDetailRefreshSeq((current) => current + 1)
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      triggerError()
      setError(errorMessageOr(err, rerunChecksFailed), item)
    } finally {
      finish()
    }
  }

  const toggleGitHubFileViewed = async (
    item: GitHubTaskItem,
    file: NonNullable<Extract<DetailPayload, { provider: 'github' }>['files'][number]>
  ): Promise<void> => {
    if (!client || item.source.type !== 'pr') {
      return
    }
    if (
      detailPayload?.provider !== 'github' ||
      detailPayload.targetKey !== githubTaskKey(item.source) ||
      !detailPayload.pullRequestId
    ) {
      setError(
        translate(
          'tasks.itemActions.syncViewedStateUnavailable',
          'Unable to sync viewed state for this pull request.'
        ),
        item
      )
      return
    }
    const viewed = file.viewerViewedState !== 'VIEWED'
    const finish = tryBeginMutation()
    if (!finish) {
      return
    }
    clearErrors(item)
    const isCurrent = claimPublication(item, detailPayload)
    try {
      const reply = await githubPullRequestFileViewedWrite.request(
        client,
        {
          repo: `id:${item.source.repoId}`,
          pullRequestId: detailPayload.pullRequestId,
          prRepo: requireGitHubTaskTarget(item.source).repository,
          path: file.path,
          viewed
        },
        { timeoutMs: 30_000 }
      )
      if (githubPullRequestFileViewedWrite.interpret(reply) !== true) {
        throw new Error(
          translate(
            'tasks.itemActions.syncViewedStateFailed',
            'Failed to sync viewed state with GitHub.'
          )
        )
      }
      if (!isCurrent()) {
        return
      }
      setDetailPayload((current) =>
        current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
          ? {
              ...current,
              files: current.files.map((candidate) =>
                candidate.path === file.path
                  ? { ...candidate, viewerViewedState: viewed ? 'VIEWED' : 'UNVIEWED' }
                  : candidate
              )
            }
          : current
      )
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      triggerError()
      setError(
        errorMessageOr(err, () =>
          translate('tasks.itemActions.updateViewedStateFailed', 'Failed to update viewed state')
        ),
        item
      )
    } finally {
      finish()
    }
  }

  // Every comment row depends on this; a new identity re-renders the whole discussion.
  const toggleGitHubReviewThread = useCallback(
    async (item: GitHubTaskItem, comment: DetailComment) => {
      if (!client || item.source.type !== 'pr' || !comment.threadId) {
        return
      }
      const resolve = !comment.isResolved
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      clearErrors(item)
      const isCurrent = claimPublication(item, detailPayload)
      try {
        const reply = await githubReviewThreadResolve.request(
          client,
          {
            repo: `id:${item.source.repoId}`,
            threadId: comment.threadId,
            prRepo: requireGitHubTaskTarget(item.source).repository,
            resolve
          },
          { timeoutMs: 30_000 }
        )
        if (githubReviewThreadResolve.interpret(reply) !== true) {
          throw new Error(
            resolve
              ? translate('tasks.itemActions.resolveThreadFailed', 'Failed to resolve thread')
              : translate('tasks.itemActions.reopenThreadFailed', 'Failed to reopen thread')
          )
        }
        if (!isCurrent()) {
          return
        }
        setDetailPayload((current) =>
          current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
            ? {
                ...current,
                comments: current.comments.map((candidate) =>
                  candidate.threadId === comment.threadId
                    ? { ...candidate, isResolved: resolve }
                    : candidate
                )
              }
            : current
        )
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(errorMessageOr(err, updateReviewThreadFailed), item)
      } finally {
        finish()
      }
    },
    [claimPublication, client, detailPayload, setDetailPayload, setError, tryBeginMutation]
  )

  const loadGitHubFileContents = async (item: GitHubTaskItem, file: GitHubDetailFile) => {
    if (
      !client ||
      item.source.type !== 'pr' ||
      detailPayload?.provider !== 'github' ||
      detailPayload.targetKey !== githubTaskKey(item.source) ||
      !detailPayload.headSha ||
      !detailPayload.baseSha
    ) {
      setError(
        translate(
          'tasks.itemActions.loadFileContentsUnavailable',
          'Unable to load file contents for this pull request.'
        ),
        item
      )
      return
    }
    clearErrors(item)
    const request = beginFileLoad(
      file.path,
      claimPublication(item, detailPayload),
      () => void loadGitHubFileContents(item, file)
    )
    const isCurrent = request.canPublish
    try {
      const reply = await githubPullRequestFileContentsRead.request(
        client,
        {
          repo: `id:${item.source.repoId}`,
          prNumber: item.source.number,
          prRepo: requireGitHubTaskTarget(item.source).repository,
          path: file.path,
          oldPath: file.oldPath,
          status: file.status ?? 'modified',
          headSha: detailPayload.headSha,
          baseSha: detailPayload.baseSha
        },
        { timeoutMs: 30_000 }
      )
      const contents = githubPullRequestFileContentsRead.interpret(reply)
      if (!isCurrent()) {
        return
      }
      setPrFileContents((current) => ({ ...current, [file.path]: contents }))
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      setError(
        errorMessageOr(err, () =>
          translate('tasks.itemActions.loadFileContentsFailed', 'Failed to load file contents')
        ),
        item
      )
    } finally {
      request.finish()
    }
  }

  const toggleGitHubFileExpansion = async (item: GitHubTaskItem, file: GitHubDetailFile) => {
    if (expandedPrFilePath === file.path) {
      setExpandedPrFilePath(null)
      return
    }
    setExpandedPrFilePath(file.path)
    if (prFileContents[file.path]) {
      return
    }
    await loadGitHubFileContents(item, file)
  }

  const addGitHubFileReviewComment = async (
    item: GitHubTaskItem,
    file: GitHubDetailFile,
    line: number
  ): Promise<void> => {
    if (!client || item.source.type !== 'pr') {
      return
    }
    if (
      detailPayload?.provider !== 'github' ||
      detailPayload.targetKey !== githubTaskKey(item.source) ||
      !detailPayload.headSha
    ) {
      setError(
        translate(
          'tasks.itemActions.missingPrHeadSha',
          'Unable to comment without the PR head SHA.'
        ),
        item
      )
      return
    }
    const draftKey = `${file.path}:${line}`
    const body = (prFileCommentDrafts[draftKey] ?? '').trim()
    if (!body) {
      return
    }
    const finish = tryBeginMutation()
    if (!finish) {
      return
    }
    clearErrors(item)
    const isCurrent = claimPublication(item, detailPayload)
    try {
      const reply = await githubReviewCommentWrite.request(
        client,
        {
          repo: `id:${item.source.repoId}`,
          prNumber: item.source.number,
          prRepo: requireGitHubTaskTarget(item.source).repository,
          commitId: detailPayload.headSha,
          path: file.path,
          line,
          body
        },
        { timeoutMs: 30_000 }
      )
      const result = githubReviewCommentWrite.interpret(reply)
      if (result.ok === false) {
        throw new Error(result.error ?? addReviewCommentFailed())
      }
      if (!isCurrent()) {
        return
      }
      const comment: DetailComment = result.comment ?? {
        id: `local-${Date.now()}`,
        author: 'You',
        body,
        createdAt: new Date().toISOString(),
        path: file.path,
        line
      }
      setPrFileCommentDrafts((current) => deleteDraftIfUnchanged(current, draftKey, body))
      setDetailPayload((current) =>
        current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
          ? { ...current, comments: [...current.comments, comment] }
          : current
      )
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      triggerError()
      setError(errorMessageOr(err, addReviewCommentFailed), item)
    } finally {
      finish()
    }
  }
  return {
    ...model,
    rerunGitHubChecks,
    toggleGitHubFileViewed,
    toggleGitHubReviewThread,
    toggleGitHubFileExpansion,
    addGitHubFileReviewComment
  }
}

export type GithubCheckFileActionsModel = HostedCommentReviewActionsModel &
  ReturnType<typeof useMobileTasksGithubCheckFileActions>
