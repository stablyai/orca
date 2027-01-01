import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import type { PRComment } from '#shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import {
  getCommentReplyTargetCandidates,
  resolveCommentReplyTarget
} from '@/components/github/comment-reply-target-state'
import {
  addIssueCommentForRepo,
  addPRReviewCommentReplyForRepo
} from '@/components/github/github-work-item-comment-mutations'
import {
  buildPRCommentConversationReplyBody,
  commentBodyKeepingBlockIndent
} from '@/lib/source-control/review/comments/pr-comment-conversation-reply-body'
import {
  attachPRReviewReplyParent,
  canPostPRReviewThreadReply,
  resolvePRReviewReplyTarget
} from '@/components/right-sidebar/checks-panel/comments/pr-comments-ai-launch-ack'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

/** Which comment has its reply box open, and posting what is written there. */
export function useConversationReplies({
  item,
  comments,
  visibleComments,
  canUseRepoMutationContext,
  repoPath,
  repoId,
  sourceContext,
  prRepo,
  onCommentAdded
}: {
  item: GitHubWorkItem
  comments: PRComment[]
  visibleComments: PRComment[]
  canUseRepoMutationContext: boolean
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubRepositoryIdentity | null
  onCommentAdded: (comment: PRComment) => void
}): {
  replyingTo: number | null
  toggleReply: (commentId: number) => void
  cancelReply: (commentId: number) => void
  /** Resolves true once GitHub has the reply. */
  postReply: (comment: PRComment, replyBody: string) => Promise<boolean>
} {
  const [replyingTo, setReplyingTo] = useState<number | null>(null)
  const candidates = getCommentReplyTargetCandidates(item.type, comments, visibleComments)
  const resolvedReplyingTo = resolveCommentReplyTarget(replyingTo, candidates)
  if (resolvedReplyingTo !== replyingTo) {
    // Why: filters/refetches can hide the active reply target; clear before paint so a stale composer doesn't flash for the wrong comment set.
    setReplyingTo(resolvedReplyingTo)
  }

  const toggleReply = useCallback((commentId: number): void => {
    setReplyingTo((current) => (current === commentId ? null : commentId))
  }, [])
  const cancelReply = useCallback((commentId: number): void => {
    setReplyingTo((current) => (current === commentId ? null : current))
  }, [])

  const postReply = useCallback(
    async (comment: PRComment, replyBody: string): Promise<boolean> => {
      if (!canUseRepoMutationContext) {
        toast.error(
          translate(
            'auto.components.GitHubItemDialog.745c9089ec',
            'Unable to reply without a repository path.'
          )
        )
        return false
      }
      // Reply within review threads instead of creating unrelated top-level conversation comments.
      const reviewTarget =
        item.type === 'pr' && canPostPRReviewThreadReply(comment)
          ? resolvePRReviewReplyTarget(comments, comment)
          : null
      const result = reviewTarget
        ? await addPRReviewCommentReplyForRepo({
            repoPath: repoPath ?? '',
            repoId: repoId ?? item.repoId,
            sourceContext,
            prNumber: item.number,
            prRepo,
            commentId: reviewTarget.id,
            body: commentBodyKeepingBlockIndent(replyBody),
            threadId: reviewTarget.threadId,
            path: reviewTarget.path,
            line: reviewTarget.line
          })
        : await addIssueCommentForRepo({
            repoPath: repoPath ?? '',
            repoId: repoId ?? item.repoId,
            sourceContext,
            number: item.number,
            // Why: a GitHub App login carries a [bot] suffix that never resolves as a mention.
            body: buildPRCommentConversationReplyBody(comment.author, replyBody),
            type: item.type,
            prRepo
          })

      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            translate('auto.components.GitHubItemDialog.283699bc82', 'Failed to post reply.')
        )
        return false
      }
      onCommentAdded(
        reviewTarget ? attachPRReviewReplyParent(result.comment, reviewTarget) : result.comment
      )
      setReplyingTo((current) => (current === comment.id ? null : current))
      toast.success(translate('auto.components.GitHubItemDialog.10f4ff5be8', 'Reply posted.'))
      return true
    },
    [
      canUseRepoMutationContext,
      comments,
      item.number,
      item.repoId,
      item.type,
      onCommentAdded,
      prRepo,
      repoId,
      repoPath,
      sourceContext
    ]
  )

  return { replyingTo: resolvedReplyingTo, toggleReply, cancelReply, postReply }
}
