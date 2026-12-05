import React from 'react'
import { LoaderCircle, RefreshCw } from 'lucide-react'

import { LinearIssueCommentFooter } from '@/components/task-page/linear/item-drawer/linear-item-drawer-comment-footer'
import type { LinearLocalComment } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatLinearIssueRelativeTime } from '@/components/task-page/linear/issue-workspace/linear-issue-workspace-text'
import type { LinearComment, LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'

function LinearIssueAvatar({
  avatarUrl,
  name,
  className = 'size-6'
}: {
  avatarUrl?: string
  name?: string
  className?: string
}): React.JSX.Element {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name ?? ''}
        className={`${className} shrink-0 rounded-full object-cover`}
      />
    )
  }
  const initial = name?.trim().charAt(0).toUpperCase() || '?'
  return (
    <span
      className={`${className} flex shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium text-muted-foreground`}
      aria-hidden="true"
    >
      {initial}
    </span>
  )
}

export function LinearIssueActivity({
  issue,
  comments,
  commentsLoading,
  commentsError,
  onRetryComments,
  onCommentAdded,
  sourceContext
}: {
  issue: LinearIssue
  comments: LinearComment[]
  commentsLoading: boolean
  commentsError: string | null
  onRetryComments: () => Promise<void>
  onCommentAdded: (comment: LinearLocalComment) => void
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <section className="mt-8 border-t border-border/60 pt-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">
          {t('auto.components.LinearIssueWorkspace.543970c87a', 'Activity')}
        </h2>
        <span className="text-xs text-muted-foreground">
          {formatLinearIssueRelativeTime(issue.updatedAt, intlLocale)}
        </span>
      </div>

      {/* Composer at top, matching BidChex so replies appear right below where you type */}
      <div className="mb-5">
        <LinearIssueCommentFooter
          issueId={issue.id}
          workspaceId={issue.workspaceId}
          onCommentAdded={onCommentAdded}
          variant="linear-page"
          sourceContext={sourceContext}
        />
      </div>

      {commentsError ? (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span>{commentsError}</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => void onRetryComments()}
            disabled={commentsLoading}
            className="gap-1"
          >
            {commentsLoading ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.LinearIssueWorkspace.b0eac92d85', 'Retry')}
          </Button>
        </div>
      ) : null}

      {commentsLoading && comments.length === 0 ? (
        <div className="flex items-center justify-center py-6">
          <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
        </div>
      ) : comments.length > 0 ? (
        <div className="flex flex-col gap-3">
          {comments.map((comment) => (
            <article key={comment.id} className="flex gap-2.5">
              <LinearIssueAvatar
                avatarUrl={comment.user?.avatarUrl}
                name={comment.user?.displayName}
                className="mt-0.5 size-6"
              />
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex min-w-0 items-center gap-2 text-xs">
                  <span className="truncate font-medium text-foreground">
                    {comment.user?.displayName ??
                      t('auto.components.LinearIssueWorkspace.ca8778c124', 'Unknown')}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {formatLinearIssueRelativeTime(comment.createdAt, intlLocale)}
                  </span>
                </div>
                <div className="rounded-md border border-border/60 bg-card px-3.5 py-2.5">
                  <CommentMarkdown content={comment.body} className="text-[13px] leading-6" />
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </section>
  )
}
