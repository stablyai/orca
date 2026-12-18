import { useCallback } from 'react'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { appStoreActions } from '@/store/actions'
import { toast } from 'sonner'
import { mergePRCommentIntoList } from '@/store/github/comments/pr-comment-cache'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import {
  setReactionOnSubject,
  restoreReactionOnSubject
} from '@/lib/source-control/review/comments/pr-comment-reactions'
import { buildPRCommentConversationReplyBody } from './pr-comment-conversation-reply-body'
import {
  attachPRReviewReplyParent,
  canPostPRReviewThreadReply,
  resolvePRReviewReplyThreadId
} from './pr-comments-ai-launch-ack'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelCommentResolutionState } from './use-checks-panel-comment-resolution'
import type { ChecksPanelComposerState } from '../review-actions/use-checks-panel-composer-state'
import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import { isMutablePRConversationComment } from '../../../../../../shared/github/comments/pr-comment-mutability'
import type {
  GitHubReactionContent,
  PRComment
} from '../../../../../../shared/github/comments/comment-types'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitHubSlugApiForWorkspace } from '@/runtime/repository-github/github-slug-owner-api'
import { errorMessage } from '../../../../../../shared/errors/error-message'

type ChecksPanelCommentMutationsInput = Pick<
  ChecksPanelControllerState,
  | 'activeWorktree'
  | 'addPRConversationComment'
  | 'addPRReviewCommentReply'
  | 'branch'
  | 'commentsRef'
  | 'confirm'
  | 'repo'
  | 'setComments'
  | 'setPRCommentReaction'
> &
  Pick<ChecksPanelCommentResolutionState, 'commentsDisabledReason'> &
  Pick<ChecksPanelComposerState, 'isCurrentAsyncResult'> &
  Pick<ChecksPanelContextState, 'pr' | 'prCacheKey' | 'prNumber'>

export function useChecksPanelCommentMutations(model: ChecksPanelCommentMutationsInput) {
  const {
    activeWorktree,
    addPRConversationComment,
    addPRReviewCommentReply,
    branch,
    commentsDisabledReason,
    commentsRef,
    confirm,
    isCurrentAsyncResult,
    pr,
    prCacheKey,
    prNumber,
    repo,
    setComments,
    setPRCommentReaction
  } = model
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
      const result = await addPRConversationComment(repo.path, prNumber, body, {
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
      const result = await gitHubSlugApiForWorkspace(repo, activeWorktree)
        .updateIssueCommentBySlug({
          owner: pr.prRepo.owner,
          repo: pr.prRepo.repo,
          host: githubProjectHost(pr.prRepo.host),
          commentId: comment.id,
          body,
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
        return false
      }
      const applyEdit = (entries: PRComment[]): PRComment[] => {
        let changed = false
        const next = entries.map((entry) => {
          if (entry.id !== comment.id || entry.body === body) {
            return entry
          }
          changed = true
          return { ...entry, body }
        })
        return changed ? next : entries
      }
      appStoreActions.patchCachedPRComments(repo.path, prNumber, applyEdit, {
        repoId: repo.id,
        repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
        prRepo: pr.prRepo
      })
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
      const applyDelete = (entries: PRComment[]): PRComment[] =>
        entries.some((entry) => entry.id === comment.id)
          ? entries.filter((entry) => entry.id !== comment.id)
          : entries
      appStoreActions.patchCachedPRComments(repo.path, prNumber, applyDelete, {
        repoId: repo.id,
        repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
        prRepo: pr.prRepo
      })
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
      const previousReaction = comment.reactions?.find((reaction) => reaction.content === content)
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
          restoreReactionOnSubject(current, reactionSubjectId, content, previousReaction)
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
      const result = canPostPRReviewThreadReply(comment)
        ? await addPRReviewCommentReply(repo.path, prNumber, comment.id, body, {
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
