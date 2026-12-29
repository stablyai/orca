import React from 'react'
import { MessageSquare } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  getPRCommentAudienceEmptyLabel,
  getPrCommentAudienceFilters
} from '@/lib/source-control/review/comments/pr-comment-audience-labels'
import {
  getPRCommentGroupId,
  type PRCommentGroup
} from '../../../../../shared/source-control/review-comments/pr-comment-groups'
import type { PRCommentAudienceFilter } from '../../../../../shared/source-control/review-comments/pr-comment-audience'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { WorkItemCommentsUnavailable } from '@/components/github-item-dialog/load-item-details/work-item-details-error-pane'
import type { MentionOption } from '../page-types'
import { useTranslate } from '@/i18n/use-translate'
import { ConversationCommentGroup } from './comment-group'
import { CommentAudienceFilterLoading, CommentCardsLoading } from './conversation-loading'

export function ConversationCommentsList({
  itemType,
  comments,
  loadingSkeleton = false,
  unavailable,
  onRetry,
  visibleComments,
  visibleCommentGroups,
  commentFilter,
  commentCounts,
  repoPath,
  repoId,
  sourceContext,
  prNumber,
  prRepo,
  files,
  headSha,
  baseSha,
  markdownGitHubRepo,
  mentionOptions,
  resolvedReplyingTo,
  onFilterChange,
  onToggleReply,
  onSubmitReply
}: {
  itemType: 'issue' | 'pr'
  comments: PRComment[]
  /** Cold read: no details yet. Never shows "No comments yet." before a read confirms it. */
  loadingSkeleton?: boolean
  unavailable: boolean
  onRetry: () => void
  visibleComments: PRComment[]
  visibleCommentGroups: PRCommentGroup[]
  commentFilter: PRCommentAudienceFilter
  commentCounts: Record<PRCommentAudienceFilter, number>
  repoPath: string | null
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo: GitHubOwnerRepo | null
  files: GitHubPRFile[]
  headSha: string | undefined
  baseSha: string | undefined
  markdownGitHubRepo: { owner: string; repo: string; host?: string } | null
  mentionOptions: MentionOption[]
  resolvedReplyingTo: number | null
  onFilterChange: (value: PRCommentAudienceFilter) => void
  onToggleReply: (commentId: number) => void
  onSubmitReply: (comment: PRComment, replyBody: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-center gap-2 pt-1">
        <MessageSquare className="size-4 text-muted-foreground" />
        <span className="text-[13px] font-medium text-foreground">
          {t('auto.components.PullRequestPage.3463d10a63', 'Comments')}
        </span>
        {comments.length > 0 && (
          <span className="rounded-full border border-border/50 bg-muted/30 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
            {comments.length}
          </span>
        )}
      </div>

      {loadingSkeleton && itemType === 'pr' && <CommentAudienceFilterLoading />}

      {!loadingSkeleton && itemType === 'pr' && comments.length > 0 && (
        <div className="grid grid-cols-3 rounded-lg border border-border/50 bg-background p-0.5">
          {getPrCommentAudienceFilters().map((filter) => {
            const isActive = commentFilter === filter.value
            return (
              <button
                key={filter.value}
                type="button"
                className={cn(
                  'flex h-8 items-center justify-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors',
                  isActive && 'bg-muted text-foreground'
                )}
                aria-pressed={isActive}
                onClick={() => onFilterChange(filter.value)}
              >
                <span>{filter.label}</span>
                <span className="tabular-nums">{commentCounts[filter.value]}</span>
              </button>
            )
          })}
        </div>
      )}

      {loadingSkeleton ? (
        <CommentCardsLoading />
      ) : comments.length === 0 && unavailable ? (
        <WorkItemCommentsUnavailable onRetry={onRetry} />
      ) : comments.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/50 px-3 py-6 text-left text-[13px] text-muted-foreground">
          {t('auto.components.PullRequestPage.d2d589556c', 'No comments yet.')}
        </div>
      ) : visibleComments.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/50 px-3 py-6 text-center text-[13px] text-muted-foreground">
          {getPRCommentAudienceEmptyLabel(commentFilter, t)}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          {visibleCommentGroups.map((group) => (
            <ConversationCommentGroup
              key={getPRCommentGroupId(group)}
              group={group}
              repoPath={repoPath}
              repoId={repoId}
              sourceContext={sourceContext}
              itemType={itemType}
              prNumber={prNumber}
              prRepo={prRepo}
              files={files}
              headSha={headSha}
              baseSha={baseSha}
              markdownGitHubRepo={markdownGitHubRepo}
              mentionOptions={mentionOptions}
              resolvedReplyingTo={resolvedReplyingTo}
              onToggleReply={onToggleReply}
              onSubmitReply={onSubmitReply}
            />
          ))}
        </div>
      )}
    </>
  )
}
