import type { DecoratedDiffComment } from '@/components/diff-comments/decorated-diff-comment'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import { getPRInlineCommentPlacement } from '../../../../../shared/github/comments/pr-inline-comment-placement'
import type { PendingReviewComment } from '../review/pending-review-store'

export function buildInlineReviewComments(
  comments: PRComment[],
  repoId: string,
  prNumber: number,
  intlLocale?: string
): DecoratedDiffComment[] {
  return comments.flatMap((comment): DecoratedDiffComment[] => {
    const placement = getPRInlineCommentPlacement(comment)
    if (!placement) {
      return []
    }
    const createdAtMs = new Date(comment.createdAt).getTime()
    return [
      {
        id: `github-pr-comment:${comment.id}`,
        worktreeId: `github-pr:${repoId}:${prNumber}`,
        filePath: placement.path,
        source: 'diff',
        startLine: placement.startLine,
        lineNumber: placement.line,
        body: comment.body,
        createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        side: 'modified',
        author: comment.author,
        authorAvatarUrl: comment.authorAvatarUrl,
        createdAtLabel: formatRelativeTime(comment.createdAt, intlLocale),
        url: comment.url,
        canDelete: false,
        canEdit: false
      }
    ]
  })
}

export const PENDING_REVIEW_COMMENT_ID_PREFIX = 'github-pr-pending:'

export function buildPendingReviewInlineComments(
  comments: readonly PendingReviewComment[],
  repoId: string,
  prNumber: number,
  pendingLabel: string
): DecoratedDiffComment[] {
  return comments.map((comment) => ({
    id: `${PENDING_REVIEW_COMMENT_ID_PREFIX}${comment.id}`,
    worktreeId: `github-pr:${repoId}:${prNumber}`,
    filePath: comment.path,
    source: 'diff',
    startLine: comment.startLine,
    lineNumber: comment.line,
    body: comment.body,
    createdAt: comment.createdAt,
    side: 'modified',
    // Why: a defined author keeps the AI-notes send menu off GitHub review comments.
    author: pendingLabel,
    canDelete: true,
    canEdit: true
  }))
}

export function pendingReviewCommentIdFromInlineId(inlineId: string): string | null {
  return inlineId.startsWith(PENDING_REVIEW_COMMENT_ID_PREFIX)
    ? inlineId.slice(PENDING_REVIEW_COMMENT_ID_PREFIX.length)
    : null
}
