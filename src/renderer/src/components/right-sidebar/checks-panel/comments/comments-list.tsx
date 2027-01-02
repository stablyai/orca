import React from 'react'
import { MessageSquare } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Collapse } from '@/components/ui/collapse'
import {
  SendNotesButton,
  SendNotesSlot
} from '@/components/editor/review-note-delivery/SendNotesButton'
import { getPRCommentAudienceEmptyLabel } from '@/lib/source-control/review/comments/pr-comment-audience-labels'
import { useTranslate } from '@/i18n/use-translate'
import { ResolvedCommentGroupsSection } from './comment-group'
import { CommentsAudienceLoading, CommentsListLoading } from './comments-list-loading'
import {
  AddCommentButton,
  CommentAudienceTabs,
  CommentsDisplayMenu,
  CommentsSendToAiActions
} from './comments-list-header-controls'
import { type PRCommentsListProps, useCommentsListState } from './use-comments-list-state'

export function PRCommentsList(
  props: PRCommentsListProps & {
    loadingSkeleton: boolean
    /** False until a read settles: an unread list must not claim there are no comments. */
    commentsRead?: boolean
  }
): React.JSX.Element {
  const t = useTranslate()
  const {
    comments,
    commentsError,
    commentsLoading,
    loadingSkeleton,
    commentsRead = true,
    reviewKind = 'PR',
    commentsDisabled,
    commentsDisabledReason,
    resolveCommentsWithAIDisabled,
    resolveCommentsWithAIDisabledReason,
    onAddComment,
    onResolveSelectedCommentsWithAI,
    onReply,
    onResolve,
    onEditComment,
    onDeleteComment,
    onSetReaction,
    onOpenLocation
  } = props
  const {
    reviewKey,
    presentation,
    commentFilter,
    setCommentFilter,
    displayMode,
    setDisplayMode,
    replyingCommentId,
    setReplyingCommentId,
    startReply,
    isAddingComment,
    botAuthorOverrides,
    commentCounts,
    isSelectingForAI,
    sendAllGroups,
    selectedGroups,
    selectedCommentQueueCount,
    clearSelection,
    visibleComments,
    triageGroups,
    timelineGroups,
    canShowResolveWithAI,
    startAddComment,
    renderCommentGroup,
    renderAddCommentComposer,
    now
  } = useCommentsListState(props)
  const showLoading = loadingSkeleton && !isAddingComment
  return (
    <div className="border-t border-border">
      <div
        className={cn(
          presentation.sectionHeader,
          // Keep filters and Add Comment reachable while the sidebar scrolls through long threads.
          'sticky top-0 z-10 bg-sidebar/95 backdrop-blur-sm'
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare className="size-3.5 text-muted-foreground" />
          <span className={presentation.sectionHeaderLabel}>
            {t('auto.components.right.sidebar.checks.panel.content.94557d68e2', 'Comments')}
          </span>
          {comments.length > 0 && (
            <span className={presentation.sectionCount}>{comments.length}</span>
          )}
          {canShowResolveWithAI && isSelectingForAI ? (
            <SendNotesSlot>
              {selectedCommentQueueCount > 0 ? (
                <SendNotesButton
                  count={selectedCommentQueueCount}
                  noun="comments"
                  chevron={false}
                  flush
                  disabled={commentsLoading || resolveCommentsWithAIDisabled}
                  disabledReason={
                    resolveCommentsWithAIDisabled ? resolveCommentsWithAIDisabledReason : undefined
                  }
                  onClick={() => onResolveSelectedCommentsWithAI?.(selectedGroups)}
                />
              ) : null}
            </SendNotesSlot>
          ) : null}
          <div className="-mr-1 ml-auto flex items-center gap-0.5">
            {canShowResolveWithAI && (
              <CommentsSendToAiActions
                reviewKind={reviewKind}
                loading={commentsLoading}
                disabled={resolveCommentsWithAIDisabled || sendAllGroups.length === 0}
                disabledReason={resolveCommentsWithAIDisabledReason}
                onSend={() => onResolveSelectedCommentsWithAI?.(sendAllGroups)}
                onClearQueue={isSelectingForAI ? clearSelection : undefined}
              />
            )}
            {comments.length > 0 && (
              <CommentsDisplayMenu displayMode={displayMode} onDisplayModeChange={setDisplayMode} />
            )}
            {onAddComment && !isAddingComment && (
              <AddCommentButton
                startsConversation={comments.length === 0}
                disabled={commentsDisabled}
                disabledReason={commentsDisabledReason}
                onClick={startAddComment}
              />
            )}
          </div>
        </div>
        {comments.length > 0 && (
          <CommentAudienceTabs
            presentation={presentation}
            selected={commentFilter}
            counts={commentCounts}
            onSelect={setCommentFilter}
          />
        )}
        {showLoading && <CommentsAudienceLoading presentation={presentation} />}
      </div>

      {commentsError && (
        <div
          role="alert"
          className={cn(
            'px-3 text-2xs break-words text-destructive',
            comments.length > 0 ? 'border-b border-border/50 bg-destructive/10 py-2' : 'py-5'
          )}
        >
          {commentsError}
        </div>
      )}
      {showLoading ? (
        <CommentsListLoading presentation={presentation} />
      ) : comments.length === 0 ? (
        !commentsError &&
        commentsRead &&
        !onAddComment && (
          <div className="flex items-center justify-center py-5 text-[11px] text-muted-foreground">
            {t('auto.components.right.sidebar.checks.panel.content.755be805f6', 'No comments')}
          </div>
        )
      ) : visibleComments.length === 0 ? (
        <div className="flex items-center justify-center py-5 text-[11px] text-muted-foreground">
          {getPRCommentAudienceEmptyLabel(commentFilter, t)}
        </div>
      ) : (
        <div className={presentation.list}>
          {displayMode === 'timeline' ? (
            timelineGroups.map(renderCommentGroup)
          ) : (
            <>
              {triageGroups.open.length > 0 ? (
                <>
                  <div className={presentation.sectionTriageLabel}>
                    {t(
                      'auto.components.right.sidebar.checks.panel.content.c3a8e5d710',
                      'Needs review · {{value0}}',
                      { value0: triageGroups.open.length }
                    )}
                  </div>
                  {triageGroups.open.map(renderCommentGroup)}
                </>
              ) : null}
              {triageGroups.conversation.map(renderCommentGroup)}
              <ResolvedCommentGroupsSection
                reviewKey={reviewKey}
                imageUploadAddress={props.imageUploadAddress}
                editImageUploadAddress={props.editImageUploadAddress}
                groups={triageGroups.resolved}
                botAuthorOverrides={botAuthorOverrides}
                replyingCommentId={replyingCommentId}
                now={now}
                replyDisabled={commentsDisabled}
                replyDisabledReason={commentsDisabledReason}
                presentation={presentation}
                onResolve={onResolve}
                onStartReply={startReply}
                onCancelReply={(commentId) =>
                  setReplyingCommentId((current) => (current === commentId ? null : current))
                }
                onReply={onReply}
                onEditComment={onEditComment}
                onDeleteComment={onDeleteComment}
                onSetReaction={onSetReaction}
                onOpenLocation={onOpenLocation}
              />
            </>
          )}
        </div>
      )}
      {/* One place, so a list that empties or fills keeps the typed text. */}
      {onAddComment && (
        <Collapse open={isAddingComment}>
          {renderAddCommentComposer(comments.length === 0)}
        </Collapse>
      )}
    </div>
  )
}
