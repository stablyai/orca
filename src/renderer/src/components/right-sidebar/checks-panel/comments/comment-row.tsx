import { GitHubImageTextarea } from '@/components/github/GitHubImageTextarea'
import {
  useGitHubImagePending,
  type GitHubImageIntake
} from '@/components/github/use-github-image-uploads'
import React, { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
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
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { isMutablePRConversationComment } from '#shared/github/comments/pr-comment-mutability'
import { commentBodyKeepingBlockIndent } from '@/lib/source-control/review/comments/pr-comment-conversation-reply-body'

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
}: {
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
}): React.JSX.Element {
  const t = useTranslate()
  const images = useGitHubImagePending()
  const automated = isBotPRComment(comment, botAuthorOverrides)
  const canMutateComment = isMutablePRConversationComment(comment)
  const [startedEdit, setStartedEdit] = useState(false)
  const {
    body: unsentEdit,
    edited,
    setBody: setDraft,
    sending: submittingEdit,
    send: sendEdit,
    discard: discardEdit
  } = useUnsentReviewText(`${reviewKey}::edit:${comment.id}`)
  const editing = startedEdit || edited
  const draft = edited ? unsentEdit : comment.body

  const handleStartEdit = useCallback((): void => setStartedEdit(true), [])

  const closeEdit = useCallback((): void => {
    setStartedEdit(false)
    discardEdit()
  }, [discardEdit])

  const handleCancelEdit = useCallback(
    (event: React.MouseEvent): void => {
      event.stopPropagation()
      closeEdit()
    },
    [closeEdit]
  )

  const handleSaveEdit = useCallback(
    async (event: React.MouseEvent): Promise<void> => {
      event.stopPropagation()
      if (images.pendingRef.current) {
        return
      }
      const sentBody = commentBodyKeepingBlockIndent(draft)
      if (!onEditComment || !sentBody || sentBody === commentBodyKeepingBlockIndent(comment.body)) {
        closeEdit()
        return
      }
      // An untouched draft can differ by its trimmed whitespace; keep it shown while it saves.
      setDraft(draft)
      if (await sendEdit(() => onEditComment(comment, sentBody))) {
        setStartedEdit(false)
      }
    },
    [closeEdit, comment, draft, images.pendingRef, onEditComment, sendEdit, setDraft]
  )

  const handleDelete = useCallback((): void => {
    void onDeleteComment?.(comment)
  }, [comment, onDeleteComment])

  const sentBody = commentBodyKeepingBlockIndent(draft)
  const canSaveEdit =
    !images.pending &&
    !submittingEdit &&
    sentBody.length > 0 &&
    sentBody !== commentBodyKeepingBlockIndent(comment.body)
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
  const queueButton =
    !isReply && onQueueForAgent ? <QueueForAgentButton onQueueForAgent={onQueueForAgent} /> : null

  const hoverActions = !editing ? (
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
        onStartEdit={canMutateComment && onEditComment ? handleStartEdit : undefined}
        onDelete={canMutateComment && onDeleteComment ? handleDelete : undefined}
        onQueueForAgent={!isReply ? onQueueForAgent : undefined}
      />
    </div>
  ) : null

  const commentActions = !editing ? (
    <div className="flex shrink-0 items-center gap-0.5">
      {presentation.useCardLayout ? null : queueButton}
      {hoverActions}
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
        {automated ? (
          <span className={presentation.botBadge}>
            {t('auto.components.right.sidebar.checks.panel.content.2ba0a32bdd', 'bot')}
          </span>
        ) : null}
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
        {automated && (
          <span className={presentation.botBadge}>
            {t('auto.components.right.sidebar.checks.panel.content.2ba0a32bdd', 'bot')}
          </span>
        )}
        {!isReply && (
          <CommentLocationLabel
            comment={comment}
            className={presentation.pathBadge}
            onOpenLocation={onOpenLocation}
          />
        )}
        {!isReply ? (
          <PRCommentActionBadge
            actionState={actionState}
            isQueued={isQueued}
            presentation={presentation}
          />
        ) : null}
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
        {editing ? (
          <div
            className={cn(
              'mt-1 flex flex-col gap-1.5',
              presentation.useCardLayout ? 'px-3 pb-3' : isReply ? 'pl-5' : 'pl-[22px]'
            )}
          >
            <GitHubImageTextarea
              imageUpload={
                imageUploadAddress
                  ? { address: imageUploadAddress, onPending: images.onPending }
                  : undefined
              }
              autoFocus={startedEdit}
              aria-label={t(
                'auto.components.github.project.slug.dialog.Comments.editCommentLabel',
                'Edit comment'
              )}
              value={draft}
              onValueChange={setDraft}
              onClick={(event) => event.stopPropagation()}
              className="min-h-[60px] w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-[11px] leading-snug text-foreground"
            />
            <div className="flex justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={submittingEdit}
                onClick={handleCancelEdit}
              >
                {t('auto.components.right.sidebar.checks.panel.content.b062f55f29', 'Cancel')}
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={!canSaveEdit}
                onClick={(event) => void handleSaveEdit(event)}
              >
                {t('auto.components.right.sidebar.checks.panel.content.f6a40263ff', 'Save')}
              </Button>
            </div>
          </div>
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
