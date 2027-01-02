import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import React from 'react'
import { cn } from '@/lib/class-names'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { reviewCommentMarkdown } from './review-comment-markdown'
import { CommentReactions } from '@/components/github/CommentReactions'
import { isBotPRComment } from '#shared/source-control/review-comments/pr-comment-audience'
import type { GitHubReactionContent, PRComment } from '#shared/github/comments/comment-types'
import type { PRCommentGroupActionState } from '@/lib/source-control/review/comments/pr-comment-action-state'
import type { PRCommentPresentationClasses } from './pr-comment-presentation'
import { formatPrCommentRelativeTime } from '#shared/source-control/review-comments/pr-comment-time'
import { useTranslate } from '@/i18n/use-translate'
import {
  buildCopyText,
  CommentLocationLabel,
  CommentMoreMenu,
  CopyButton,
  PRCommentActionBadge,
  QueueForAgentButton,
  ResolveButton
} from './comment-controls'
import { isMutablePRConversationComment } from '#shared/github/comments/pr-comment-mutability'
import { CommentEditForm } from './comment-edit-form'
import { useCommentEdit } from './use-comment-edit'

type CommentRowProps = {
  reviewKey: string
  imageUploadAddress?: GitHubImageIntake['address']
  comment: PRComment
  botAuthorOverrides: ReadonlySet<string>
  isReply: boolean
  showResolve: boolean
  showReply?: boolean
  selectionControl?: React.ReactNode
  actionState: PRCommentGroupActionState
  isQueued: boolean
  replyDisabled?: boolean
  replyDisabledReason?: string
  presentation: PRCommentPresentationClasses
  now: number
  onResolve?: (threadId: string, resolve: boolean) => boolean | Promise<boolean>
  onReply?: (comment: PRComment) => void
  onEditComment?: (comment: PRComment, body: string) => Promise<boolean>
  onDeleteComment?: (comment: PRComment) => void | Promise<void>
  onSetReaction?: (
    comment: PRComment,
    content: GitHubReactionContent,
    reacted: boolean
  ) => Promise<boolean>
  onQueueForAgent?: () => void
  onOpenLocation?: (path: string, line?: number) => void
}

export function CommentRow({
  reviewKey,
  imageUploadAddress,
  comment,
  botAuthorOverrides,
  isReply,
  showResolve,
  showReply,
  selectionControl,
  actionState,
  isQueued,
  replyDisabled,
  replyDisabledReason,
  presentation,
  now,
  onResolve,
  onReply,
  onEditComment,
  onDeleteComment,
  onSetReaction,
  onQueueForAgent,
  onOpenLocation
}: CommentRowProps): React.JSX.Element {
  const t = useTranslate()
  const automated = isBotPRComment(comment, botAuthorOverrides)
  const canMutateComment = isMutablePRConversationComment(comment)
  const edit = useCommentEdit({ reviewKey, comment, onEditComment })
  const relativeTime = formatPrCommentRelativeTime(comment.createdAt, now, t)

  const authorAvatar = comment.authorAvatarUrl ? (
    <img
      src={comment.authorAvatarUrl}
      alt={comment.author}
      className={cn(isReply ? presentation.avatarReply : presentation.avatar)}
    />
  ) : (
    <div className={cn(isReply ? presentation.avatarReply : presentation.avatar)} aria-hidden />
  )

  const authorName = (
    <span className={cn(presentation.author, comment.isResolved && presentation.authorResolved)}>
      {comment.author}
    </span>
  )
  const botBadge = automated ? (
    <span className={presentation.botBadge}>
      {t('auto.components.right.sidebar.checks.panel.content.2ba0a32bdd', 'bot')}
    </span>
  ) : null
  // Only a thread's first comment says where the thread is and how it stands.
  const locationAndState = !isReply ? (
    <>
      <CommentLocationLabel
        comment={comment}
        className={presentation.pathBadge}
        onOpenLocation={onOpenLocation}
      />
      <PRCommentActionBadge
        actionState={actionState}
        isQueued={isQueued}
        presentation={presentation}
      />
    </>
  ) : null

  const commentActions = !edit.editing ? (
    <div className="flex shrink-0 items-center gap-0.5">
      {!presentation.useCardLayout && !isReply && onQueueForAgent ? (
        <QueueForAgentButton onQueueForAgent={onQueueForAgent} />
      ) : null}
      <CommentHoverActions
        comment={comment}
        botAuthorOverrides={botAuthorOverrides}
        actionState={actionState}
        showResolve={showResolve}
        showReply={showReply}
        replyDisabled={replyDisabled}
        replyDisabledReason={replyDisabledReason}
        onResolve={onResolve}
        onReply={onReply}
        onStartEdit={canMutateComment && onEditComment ? edit.start : undefined}
        onDelete={
          canMutateComment && onDeleteComment ? () => void onDeleteComment(comment) : undefined
        }
        onQueueForAgent={!isReply ? onQueueForAgent : undefined}
      />
    </div>
  ) : null

  const cardMetaRow =
    presentation.useCardLayout && !isReply ? (
      <div
        className={
          selectionControl
            ? presentation.commentHeaderMetaWithSelection
            : presentation.commentHeaderMeta
        }
      >
        {relativeTime ? <span>{relativeTime}</span> : null}
        {botBadge}
        {locationAndState}
        {onQueueForAgent ? (
          <QueueForAgentButton
            className="ml-auto can-hover:opacity-0 group-hover/comment:opacity-100 group-focus-within/comment:opacity-100"
            onQueueForAgent={onQueueForAgent}
          />
        ) : null}
      </div>
    ) : null

  const authorLine =
    presentation.useCardLayout && !isReply ? (
      <>
        <div className={presentation.commentHeaderPrimary}>
          {selectionControl}
          {authorAvatar}
          {authorName}
          {commentActions}
        </div>
        {cardMetaRow}
      </>
    ) : (
      <>
        {selectionControl}
        {authorAvatar}
        {authorName}
        {relativeTime ? (
          <span className={presentation.time} aria-hidden={presentation.time === 'hidden'}>
            {presentation.useCardLayout ? `· ${relativeTime}` : relativeTime}
          </span>
        ) : null}
        {botBadge}
        {locationAndState}
        <div className="flex-1" />
        {commentActions}
      </>
    )

  return (
    <div
      className={cn(
        'group/comment min-w-0',
        presentation.commentRow,
        isReply && presentation.commentRowReply,
        comment.isResolved && presentation.resolvedContainer
      )}
    >
      <div className="min-w-0">
        <div
          className={cn(
            isReply && presentation.useCardLayout
              ? presentation.commentHeaderReply
              : presentation.commentHeader
          )}
        >
          {authorLine}
        </div>
        {edit.editing ? (
          <CommentEditForm
            edit={edit}
            imageUploadAddress={imageUploadAddress}
            className={presentation.useCardLayout ? 'px-3 pb-3' : isReply ? 'pl-5' : 'pl-[22px]'}
          />
        ) : (
          <div className={isReply ? presentation.commentBodyReply : presentation.commentBody}>
            <CommentMarkdown
              content={comment.body}
              className={presentation.commentBodyMarkdown}
              extension={reviewCommentMarkdown}
            />
            <CommentReactions
              reactions={comment.reactions}
              onReactionChange={
                comment.reactionSubjectId && onSetReaction
                  ? (content, reacted) => onSetReaction(comment, content, reacted)
                  : undefined
              }
            />
          </div>
        )}
      </div>
    </div>
  )
}

/** Shown on hover or keyboard focus: resolve, reply, copy and the rest behind a menu. */
function CommentHoverActions({
  comment,
  botAuthorOverrides,
  actionState,
  showResolve,
  showReply,
  replyDisabled,
  replyDisabledReason,
  onResolve,
  onReply,
  onStartEdit,
  onDelete,
  onQueueForAgent
}: Pick<
  CommentRowProps,
  | 'comment'
  | 'botAuthorOverrides'
  | 'actionState'
  | 'showResolve'
  | 'showReply'
  | 'replyDisabled'
  | 'replyDisabledReason'
  | 'onResolve'
  | 'onReply'
  | 'onQueueForAgent'
> & {
  onStartEdit?: () => void
  onDelete?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-0.5 can-hover:opacity-0 group-hover/comment:opacity-100 has-[:focus-visible]:opacity-100 has-[[aria-expanded=true]]:opacity-100 transition-opacity">
      {showResolve &&
        comment.threadId != null &&
        onResolve &&
        (actionState === 'open' || actionState === 'resolved') && (
          <ResolveButton
            threadId={comment.threadId}
            isResolved={comment.isResolved ?? false}
            onResolve={onResolve}
          />
        )}
      {showReply && onReply && (
        <button
          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          title={
            replyDisabled
              ? replyDisabledReason
              : t('auto.components.right.sidebar.checks.panel.content.c1f6fc006a', 'Reply')
          }
          disabled={replyDisabled}
          onClick={(event) => {
            event.stopPropagation()
            onReply(comment)
          }}
        >
          {t('auto.components.right.sidebar.checks.panel.content.c1f6fc006a', 'Reply')}
        </button>
      )}
      <CopyButton text={buildCopyText(comment)} />
      <CommentMoreMenu
        comment={comment}
        botAuthorOverrides={botAuthorOverrides}
        onStartEdit={onStartEdit}
        onDelete={onDelete}
        onQueueForAgent={onQueueForAgent}
      />
    </div>
  )
}
