import { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { DecoratedDiffComment } from '@/components/diff-comments/decorated-diff-comment'
import type { DiffCommentDraftActions } from '@/components/diff-comments/DiffCommentDraftCard'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import {
  buildInlineReviewComments,
  buildPendingReviewInlineComments,
  pendingReviewCommentIdFromInlineId
} from './inline-comments'
import { addPullRequestLineComment } from './line-comment'
import {
  addPendingReviewComment,
  pendingReviewKey,
  removePendingReviewComment,
  type PendingReviewComment,
  updatePendingReviewComment,
  usePendingReview
} from '../review/pending-review-store'

const EMPTY_PENDING_COMMENTS: PendingReviewComment[] = []

const LINE_ACTION_SINGLE = 'single'
const LINE_ACTION_REVIEW = 'review'

// Why: GitHub's review summary shows at most the last four commented lines.
const SNIPPET_MAX_LINES = 4

function commentedLines(
  content: string,
  startLine: number,
  line: number
): { startLine: number; lines: string[] } | undefined {
  const first = Math.max(startLine, line - SNIPPET_MAX_LINES + 1)
  const lines = content
    .split('\n')
    .slice(first - 1, line)
    .map((text) => text.replace(/\r$/, ''))
  return lines.length > 0 ? { startLine: first, lines } : undefined
}

type LineCommentArgs = { lineNumber: number; startLine?: number; body: string; actionId?: string }

/** Line comments for the PR Files tab: post one now, or hold it in the pending review. */
export function usePullRequestLineComments(args: {
  comments: PRComment[]
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  headSha: string | undefined
  canStartReview: boolean
  onCommentAdded: (comment: PRComment) => void
}): {
  inlineComments: DecoratedDiffComment[]
  primaryLabel: string
  actions: DiffCommentDraftActions | undefined
  onAddLineComment: (section: DiffSection, comment: LineCommentArgs) => Promise<boolean>
  onDeleteInlineComment: (inlineId: string) => void
  onUpdateInlineComment: (inlineId: string, body: string) => Promise<boolean>
} {
  const {
    comments,
    repoPath,
    repoId,
    sourceContext,
    prNumber,
    prRepo,
    headSha,
    canStartReview,
    onCommentAdded
  } = args
  const t = useTranslate()
  const reviewKey = pendingReviewKey({ repoId, repoPath, sourceContext, prRepo, prNumber })
  const pendingReview = usePendingReview(reviewKey)
  // Why: like GitHub, a review stays on the commit it started on; after a push its lines no longer match this diff.
  const reviewOnOtherCommit = Boolean(
    pendingReview.commitId && headSha && pendingReview.commitId !== headSha
  )
  const pendingComments = reviewOnOtherCommit ? EMPTY_PENDING_COMMENTS : pendingReview.comments
  // Why: a closed or merged PR has no submit control, so comments added to its review could never be sent.
  const canAddToReview = canStartReview && !reviewOnOtherCommit
  const reviewInProgress = canAddToReview && pendingComments.length > 0
  const pendingLabel = t('auto.components.PullRequestPage.pendingReviewComment', 'Pending')
  const inlineComments = useMemo(
    () => [
      ...buildInlineReviewComments(comments, repoId, prNumber),
      ...buildPendingReviewInlineComments(pendingComments, repoId, prNumber, pendingLabel)
    ],
    [comments, pendingComments, pendingLabel, prNumber, repoId]
  )
  const singleLabel = reviewInProgress
    ? t('auto.components.PullRequestPage.addSingleComment', 'Comment now')
    : t('auto.components.GitHubItemDialog.bf43425540', 'Comment')
  const reviewLabel = reviewInProgress
    ? t('auto.components.PullRequestPage.addReviewComment', 'Add to review')
    : t('auto.components.PullRequestPage.startReview', 'Start review')
  // Why: GitHub's order: once a review is pending, Enter adds to it rather than posting alone.
  const actions = useMemo<DiffCommentDraftActions | undefined>(
    () =>
      !canAddToReview
        ? undefined
        : reviewInProgress
          ? {
              primaryId: LINE_ACTION_REVIEW,
              secondary: { id: LINE_ACTION_SINGLE, label: singleLabel }
            }
          : {
              primaryId: LINE_ACTION_SINGLE,
              secondary: { id: LINE_ACTION_REVIEW, label: reviewLabel }
            },
    [canAddToReview, reviewInProgress, reviewLabel, singleLabel]
  )

  const onAddLineComment = useCallback(
    async (section: DiffSection, { lineNumber, startLine, body, actionId }: LineCommentArgs) => {
      if (actionId === LINE_ACTION_REVIEW) {
        addPendingReviewComment(
          reviewKey,
          {
            path: section.path,
            line: lineNumber,
            ...(startLine !== undefined && startLine !== lineNumber ? { startLine } : {}),
            body,
            snippet: commentedLines(section.modifiedContent, startLine ?? lineNumber, lineNumber)
          },
          headSha
        )
        return true
      }
      return addPullRequestLineComment({
        headSha,
        section,
        lineNumber,
        startLine,
        body,
        repoPath,
        repoId,
        sourceContext,
        prNumber,
        prRepo,
        onCommentAdded
      })
    },
    [headSha, onCommentAdded, prNumber, prRepo, repoId, repoPath, reviewKey, sourceContext]
  )
  const onDeleteInlineComment = useCallback(
    (inlineId: string) => {
      const pendingId = pendingReviewCommentIdFromInlineId(inlineId)
      if (pendingId) {
        removePendingReviewComment(reviewKey, pendingId)
      }
    },
    [reviewKey]
  )
  const onUpdateInlineComment = useCallback(
    async (inlineId: string, body: string) => {
      const pendingId = pendingReviewCommentIdFromInlineId(inlineId)
      return pendingId ? updatePendingReviewComment(reviewKey, pendingId, body) : false
    },
    [reviewKey]
  )

  return {
    inlineComments,
    primaryLabel: reviewInProgress ? reviewLabel : singleLabel,
    actions,
    onAddLineComment,
    onDeleteInlineComment,
    onUpdateInlineComment
  }
}
