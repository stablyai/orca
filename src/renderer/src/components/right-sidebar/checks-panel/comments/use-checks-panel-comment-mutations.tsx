import { useCallback } from 'react'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { toast } from 'sonner'
import { mergePRCommentIntoList } from '@/store/github/comments/pr-comment-cache'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import { setReactionOnSubject } from '@/lib/source-control/review/comments/pr-comment-reactions'
import {
  buildPRCommentConversationReplyBody,
  commentBodyKeepingBlockIndent
} from '@/lib/source-control/review/comments/pr-comment-conversation-reply-body'
import {
  attachPRReviewReplyParent,
  canPostPRReviewThreadReply,
  resolvePRReviewReplyThreadId
} from './pr-comments-ai-launch-ack'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { isMutablePRConversationComment } from '#shared/github/comments/pr-comment-mutability'
import type { GitHubReactionContent, PRComment } from '#shared/github/comments/comment-types'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitHubSlugApiForWorkspace } from '@/runtime/repository-github/github-slug-owner-api'
import { errorMessage } from '#shared/errors/error-message'
import type { ChecksPanelGroups } from '../panel/panel-groups'

const commentEdits = new Map<string, Promise<void>>()

function patchPRCommentsCache(
  repo: NonNullable<ChecksPanelGroups['workspace']['repo']>,
  prNumber: number,
  prRepo: NonNullable<ChecksPanelGroups['review']['pr']>['prRepo'],
  updater: (entries: PRComment[]) => PRComment[]
): void {
  appStoreActions.patchCachedPRComments(repo.path, prNumber, updater, {
    repoId: repo.id,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
    prRepo
  })
}

function applyEditedComment(entries: PRComment[], commentId: number, body: string): PRComment[] {
  let changed = false
  const next = entries.map((entry) => {
    if (entry.id !== commentId || entry.body === body) {
      return entry
    }
    changed = true
    return { ...entry, body }
  })
  return changed ? next : entries
}

function applyDeletedComment(entries: PRComment[], commentId: number): PRComment[] {
  return entries.some((entry) => entry.id === commentId)
    ? entries.filter((entry) => entry.id !== commentId)
    : entries
}

export function useChecksPanelCommentMutations({
  workspace,
  panel,
  commentsRead,
  review,
  activeRead,
  commentResolution
}: Pick<
  ChecksPanelGroups,
  'workspace' | 'panel' | 'commentsRead' | 'review' | 'activeRead' | 'commentResolution'
>) {
  const { activeWorktree, branch, repo } = workspace
  const { confirm } = panel
  const { commentsRef, setComments } = commentsRead
  const { addPRConversationComment, addPRReviewCommentReply, setPRCommentReaction } =
    appStoreActions
  const { pr, prCacheKey, prNumber } = review
  const { isCurrentAsyncResult } = activeRead
  const { commentsDisabledReason } = commentResolution
  const handleAddPRComment = useCallback(
    async (body: string) => {
      if (!repo || !prNumber || !pr?.prRepo) {
        return { ok: false as const, error: commentsDisabledReason ?? 'Commenting unavailable.' }
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      let repoOwnerExecutionHostId: string
      try {
        repoOwnerExecutionHostId = forgeOwnerHostIdForWorkspace(repo, activeWorktree)
      } catch (error) {
        const failure = { ok: false as const, error: errorMessage(error) }
        toast.error(codeHostErrorText(failure))
        return failure
      }
      const commentBody = commentBodyKeepingBlockIndent(body)
      const result = await addPRConversationComment(repo.path, prNumber, commentBody, {
        repoId: repo.id,
        repoOwnerExecutionHostId,
        prRepo: pr.prRepo
      })
      if (!isCurrentAsyncResult(requestKey)) {
        return result.ok ? { ok: true as const } : result
      }
      if (!result.ok) {
        toast.error(codeHostErrorText(result))
        return result
      }
      setComments((prev) => mergePRCommentIntoList(prev, result.comment))
      return { ok: true as const }
    },
    [
      activeWorktree,
      addPRConversationComment,
      branch,
      commentsDisabledReason,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setComments
    ]
  )

  const handleEditComment = useCallback(
    async (comment: PRComment, body: string): Promise<boolean> => {
      if (!repo || !prNumber || !pr?.prRepo || !isMutablePRConversationComment(comment)) {
        return false
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      const prRepo = pr.prRepo
      const key = `${githubRepoIdentityKey(prRepo)}::${comment.id}`
      const api = gitHubSlugApiForWorkspace(repo, activeWorktree)
      const result = await runKeyedSerializedOperation(commentEdits, key, () =>
        api.updateIssueCommentBySlug({
          owner: prRepo.owner,
          repo: prRepo.repo,
          host: githubProjectHost(prRepo.host),
          commentId: comment.id,
          body,
          wakeWslDistro: true
        })
      ).catch((error: unknown) => ({
        ok: false as const,
        error: { message: errorMessage(error) }
      }))
      if (!result.ok) {
        if (isCurrentAsyncResult(requestKey)) {
          toast.error(result.error.message)
        }
        return false
      }
      const applyEdit = (entries: PRComment[]) => applyEditedComment(entries, comment.id, body)
      patchPRCommentsCache(repo, prNumber, pr.prRepo, applyEdit)
      if (!isCurrentAsyncResult(requestKey)) {
        return true
      }
      setComments(applyEdit)
      return true
    },
    [activeWorktree, branch, isCurrentAsyncResult, pr, prCacheKey, prNumber, repo, setComments]
  )

  const handleDeleteComment = useCallback(
    async (comment: PRComment): Promise<void> => {
      if (!repo || !prNumber || !pr?.prRepo || !isMutablePRConversationComment(comment)) {
        return
      }
      const confirmed = await confirm({
        title: translate('common.delete', 'Delete'),
        description: translate(
          'auto.components.right.sidebar.ChecksPanel.3b203c62f8',
          'This will permanently remove the comment from the PR.'
        ),
        confirmLabel: translate('auto.components.right.sidebar.ChecksPanel.786e3c143f', 'Delete'),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      const result = await gitHubSlugApiForWorkspace(repo, activeWorktree)
        .deleteIssueCommentBySlug({
          owner: pr.prRepo.owner,
          repo: pr.prRepo.repo,
          host: githubProjectHost(pr.prRepo.host),
          commentId: comment.id,
          wakeWslDistro: true
        })
        .catch((error: unknown) => ({
          ok: false as const,
          error: { message: errorMessage(error) }
        }))
      if (!result.ok) {
        if (isCurrentAsyncResult(requestKey)) {
          toast.error(result.error.message)
        }
        return
      }
      const applyDelete = (entries: PRComment[]) => applyDeletedComment(entries, comment.id)
      patchPRCommentsCache(repo, prNumber, pr.prRepo, applyDelete)
      if (!isCurrentAsyncResult(requestKey)) {
        return
      }
      setComments(applyDelete)
    },
    [
      activeWorktree,
      branch,
      confirm,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setComments
    ]
  )

  const handleSetReaction = useCallback(
    async (
      comment: PRComment,
      content: GitHubReactionContent,
      reacted: boolean
    ): Promise<boolean> => {
      const reactionSubjectId = comment.reactionSubjectId
      if (!repo || !prNumber || !pr?.prRepo || !reactionSubjectId) {
        return false
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      let optimisticApplied = false
      let ok: boolean
      try {
        const repoOwnerExecutionHostId = forgeOwnerHostIdForWorkspace(repo, activeWorktree)
        setComments((current) => setReactionOnSubject(current, reactionSubjectId, content, reacted))
        optimisticApplied = true
        ok = await setPRCommentReaction(repo.path, prNumber, reactionSubjectId, content, reacted, {
          repoId: repo.id,
          repoOwnerExecutionHostId,
          prRepo: pr.prRepo
        })
      } catch {
        ok = false
      }
      if (!isCurrentAsyncResult(requestKey) || ok) {
        return ok
      }
      if (optimisticApplied) {
        setComments((current) =>
          setReactionOnSubject(current, reactionSubjectId, content, !reacted)
        )
      }
      toast.error(
        translate(
          'auto.components.right.sidebar.ChecksPanel.updateReactionFailed',
          'Failed to update reaction.'
        )
      )
      return false
    },
    [
      activeWorktree,
      branch,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setPRCommentReaction,
      setComments
    ]
  )

  const handleReplyToComment = useCallback(
    async (comment: PRComment, body: string, options: { notifyOnFailure?: boolean } = {}) => {
      const notifyOnFailure = options.notifyOnFailure !== false
      if (!repo || !prNumber || !pr?.prRepo) {
        return { ok: false as const, error: commentsDisabledReason ?? 'Commenting unavailable.' }
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      // Prefer nested replies for review comments; GitHub conversation comments support only top-level posts.
      const parentThreadId =
        resolvePRReviewReplyThreadId({
          parent: comment,
          existingComments: commentsRef.current
        }) ?? comment.threadId
      let repoOwnerExecutionHostId: string
      try {
        repoOwnerExecutionHostId = forgeOwnerHostIdForWorkspace(repo, activeWorktree)
      } catch (error) {
        const failure = { ok: false as const, error: errorMessage(error) }
        if (notifyOnFailure) {
          toast.error(codeHostErrorText(failure))
        }
        return failure
      }
      const replyBody = commentBodyKeepingBlockIndent(body)
      const result = canPostPRReviewThreadReply(comment)
        ? await addPRReviewCommentReply(repo.path, prNumber, comment.id, replyBody, {
            repoId: repo.id,
            repoOwnerExecutionHostId,
            prRepo: pr.prRepo,
            threadId: parentThreadId,
            path: comment.path,
            line: comment.line
          })
        : await addPRConversationComment(
            repo.path,
            prNumber,
            buildPRCommentConversationReplyBody(comment.author, body),
            {
              repoId: repo.id,
              repoOwnerExecutionHostId,
              prRepo: pr.prRepo
            }
          )
      if (!isCurrentAsyncResult(requestKey)) {
        return result.ok ? { ok: true as const } : result
      }
      if (!result.ok) {
        if (notifyOnFailure) {
          toast.error(codeHostErrorText(result))
        }
        return result
      }
      // Restore omitted threadId/path on review replies so the sidebar retains parent grouping.
      const mergedComment = canPostPRReviewThreadReply(comment)
        ? attachPRReviewReplyParent(result.comment, {
            ...comment,
            threadId: parentThreadId
          })
        : result.comment
      setComments((prev) => mergePRCommentIntoList(prev, mergedComment))
      return { ok: true as const }
    },
    [
      activeWorktree,
      addPRConversationComment,
      addPRReviewCommentReply,
      branch,
      commentsDisabledReason,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setComments,
      commentsRef
    ]
  )
  return {
    handleAddPRComment,
    handleEditComment,
    handleDeleteComment,
    handleSetReaction,
    handleReplyToComment
  }
}

export type ChecksPanelCommentMutationState = ReturnType<typeof useChecksPanelCommentMutations>
