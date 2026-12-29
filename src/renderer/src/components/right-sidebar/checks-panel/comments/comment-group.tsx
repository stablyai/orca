import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import React from 'react'
import { Sparkles } from 'lucide-react'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from '@/components/ui/accordion'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { HiddenCommentFold } from '@/components/github/HiddenCommentFold'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import {
  getPRCommentGroupSurfaceClasses,
  type PRCommentPresentationClasses
} from './pr-comment-presentation'
import type {
  GitHubReactionContent,
  PRComment
} from '../../../../../../shared/github/comments/comment-types'
import {
  getPRCommentGroupId,
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../../../../shared/source-control/review-comments/pr-comment-groups'
import type { PRCommentGroupActionState } from '@/lib/source-control/review/comments/pr-comment-action-state'
import {
  RightPanelCommentComposer,
  type RightPanelCommentSubmitResult
} from './right-panel-comment-composer'
import { CommentRow } from './comment-row'
import {
  savedReviewTextKey,
  useHasUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { useTranslate } from '@/i18n/use-translate'

function ReplyComposer({
  replying,
  className,
  ...composer
}: React.ComponentProps<typeof RightPanelCommentComposer> & {
  replying: boolean
}): React.JSX.Element {
  const hasUnsentReply = useHasUnsentReviewText(composer.draftKey)
  return (
    <Collapse open={replying || hasUnsentReply}>
      <div className={className}>
        <RightPanelCommentComposer autoFocus={replying} {...composer} />
      </div>
    </Collapse>
  )
}

export function PRCommentGroupView({
  reviewKey,
  imageUploadAddress,
  editImageUploadAddress,
  group,
  botAuthorOverrides,
  replyingCommentId,
  selectionControl,
  actionState,
  isQueued,
  now,
  replyDisabled,
  replyDisabledReason,
  presentation,
  onResolve,
  onStartReply,
  onCancelReply,
  onReply,
  onEditComment,
  onDeleteComment,
  onSetReaction,
  onQueueForAgent,
  onOpenLocation
}: {
  reviewKey: string
  imageUploadAddress?: GitHubImageIntake['address']
  editImageUploadAddress?: GitHubImageIntake['address']
  group: PRCommentGroup
  botAuthorOverrides: ReadonlySet<string>
  replyingCommentId: number | null
  selectionControl?: React.ReactNode
  actionState: PRCommentGroupActionState
  isQueued: boolean
  now: number
  replyDisabled?: boolean
  replyDisabledReason?: string
  presentation: PRCommentPresentationClasses
  onResolve?: (threadId: string, resolve: boolean) => boolean | Promise<boolean>
  onStartReply?: (commentId: number) => void
  onCancelReply?: (commentId: number) => void
  onReply?: (comment: PRComment, body: string) => Promise<RightPanelCommentSubmitResult>
  onEditComment?: (comment: PRComment, body: string) => Promise<boolean>
  onDeleteComment?: (comment: PRComment) => void | Promise<void>
  onSetReaction?: (
    comment: PRComment,
    content: GitHubReactionContent,
    reacted: boolean
  ) => Promise<boolean>
  onQueueForAgent?: () => void
  onOpenLocation?: (path: string, line?: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Replies target any comment ID, including nested replies, rather than only the thread root.
  const renderReplyComposer = (comment: PRComment, nested = false): React.ReactNode =>
    onReply ? (
      <ReplyComposer
        draftKey={savedReviewTextKey(reviewKey, `reply:${comment.id}`)}
        replying={replyingCommentId === comment.id}
        className={cn(
          'px-3 pb-2',
          // Nested replies already have a rail; only the root composer adds one.
          group.kind === 'thread' && !nested && 'ml-3 border-l-2 border-border/50 pl-3'
        )}
        imageUploadAddress={imageUploadAddress}
        placeholder={t(
          'auto.components.right.sidebar.checks.panel.content.ba20d1a896',
          'Reply to {{value0}}',
          { value0: comment.author }
        )}
        submitLabel={t('auto.components.right.sidebar.checks.panel.content.c1f6fc006a', 'Reply')}
        disabled={replyDisabled}
        disabledReason={replyDisabledReason}
        onCancel={() => onCancelReply?.(comment.id)}
        onSubmit={(body) => onReply(comment, body)}
      />
    ) : null
  const startReply = onStartReply ? (comment: PRComment) => onStartReply(comment.id) : undefined
  const surfaceClassName = cn(
    getPRCommentGroupSurfaceClasses(presentation, actionState, {
      queued: isQueued
    }),
    group.kind === 'standalone' ? presentation.groupStandalone : presentation.groupThread
  )
  const sharedRowProps = {
    reviewKey,
    imageUploadAddress: editImageUploadAddress,
    botAuthorOverrides,
    actionState,
    isQueued,
    now,
    replyDisabled,
    replyDisabledReason,
    presentation,
    onResolve,
    onEditComment,
    onDeleteComment,
    onSetReaction,
    onQueueForAgent,
    onOpenLocation
  }

  const content =
    group.kind === 'standalone' ? (
      <div className={surfaceClassName} data-testid="pr-comment-group">
        <CommentRow
          comment={group.comment}
          isReply={false}
          showResolve={false}
          showReply={Boolean(onReply)}
          selectionControl={selectionControl}
          onReply={startReply}
          {...sharedRowProps}
        />
        {renderReplyComposer(group.comment)}
      </div>
    ) : (
      <div className={surfaceClassName} data-testid="pr-comment-group">
        <CommentRow
          comment={group.root}
          isReply={false}
          showResolve
          showReply={Boolean(onReply)}
          selectionControl={selectionControl}
          onReply={startReply}
          {...sharedRowProps}
        />
        {renderReplyComposer(group.root)}
        {group.replies.length > 0 && (
          <div className={presentation.repliesContainer}>
            {group.replies.map((reply) => (
              <React.Fragment key={reply.id}>
                <CommentRow
                  {...sharedRowProps}
                  comment={reply}
                  isReply
                  showResolve={false}
                  showReply={Boolean(onReply)}
                  isQueued={false}
                  now={now}
                  onReply={startReply}
                />
                {renderReplyComposer(reply, true)}
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
    )

  const { author, hiddenReason } = getPRCommentGroupRoot(group)
  const card = onQueueForAgent ? (
    <ContextMenu>
      <ContextMenuTrigger asChild>{content}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => onQueueForAgent()}>
          <Sparkles />
          {t('auto.components.right.sidebar.checks.panel.content.f8a2c91d04', 'Queue for agent')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  ) : (
    content
  )

  return (
    <HiddenCommentFold hiddenReason={hiddenReason} author={author} defaultOpen={isQueued}>
      {card}
    </HiddenCommentFold>
  )
}

export function ResolvedCommentGroupsSection({
  reviewKey,
  imageUploadAddress,
  editImageUploadAddress,
  groups,
  botAuthorOverrides,
  replyingCommentId,
  now,
  replyDisabled,
  replyDisabledReason,
  presentation,
  onResolve,
  onStartReply,
  onCancelReply,
  onReply,
  onEditComment,
  onDeleteComment,
  onSetReaction,
  onOpenLocation
}: {
  reviewKey: string
  imageUploadAddress?: GitHubImageIntake['address']
  editImageUploadAddress?: GitHubImageIntake['address']
  groups: PRCommentGroup[]
  botAuthorOverrides: ReadonlySet<string>
  replyingCommentId: number | null
  now: number
  replyDisabled?: boolean
  replyDisabledReason?: string
  presentation: PRCommentPresentationClasses
  onResolve?: (threadId: string, resolve: boolean) => boolean | Promise<boolean>
  onStartReply?: (commentId: number) => void
  onCancelReply?: (commentId: number) => void
  onReply?: (comment: PRComment, body: string) => Promise<RightPanelCommentSubmitResult>
  onEditComment?: (comment: PRComment, body: string) => Promise<boolean>
  onDeleteComment?: (comment: PRComment) => void | Promise<void>
  onSetReaction?: (
    comment: PRComment,
    content: GitHubReactionContent,
    reacted: boolean
  ) => Promise<boolean>
  onOpenLocation?: (path: string, line?: number) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (groups.length === 0) {
    return null
  }
  return (
    <div className={presentation.resolvedSection}>
      <Accordion type="single" collapsible>
        <AccordionItem value="resolved-all" className="border-b-0">
          <AccordionTrigger className={presentation.resolvedSectionTrigger}>
            <span className="min-w-0 truncate">
              {t(
                'auto.components.right.sidebar.checks.panel.content.e8b4c1a903',
                'Resolved · {{value0}}',
                { value0: groups.length }
              )}
            </span>
          </AccordionTrigger>
          <AccordionContent className={presentation.resolvedSectionContent}>
            {groups.map((group) => (
              <PRCommentGroupView
                reviewKey={reviewKey}
                imageUploadAddress={imageUploadAddress}
                editImageUploadAddress={editImageUploadAddress}
                key={getPRCommentGroupId(group)}
                group={group}
                botAuthorOverrides={botAuthorOverrides}
                replyingCommentId={replyingCommentId}
                now={now}
                actionState="resolved"
                isQueued={false}
                replyDisabled={replyDisabled}
                replyDisabledReason={replyDisabledReason}
                presentation={presentation}
                onResolve={onResolve}
                onStartReply={onStartReply}
                onCancelReply={onCancelReply}
                onReply={onReply}
                onEditComment={onEditComment}
                onDeleteComment={onDeleteComment}
                onSetReaction={onSetReaction}
                onOpenLocation={onOpenLocation}
              />
            ))}
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}
