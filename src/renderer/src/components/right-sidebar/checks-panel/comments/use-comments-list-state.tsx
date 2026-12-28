import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/class-names'
import {
  filterPRCommentsByAudience,
  getPRCommentAudienceCounts,
  type PRCommentAudienceFilter
} from '../../../../../../shared/source-control/review-comments/pr-comment-audience'
import {
  getPRCommentGroupId,
  groupPRComments,
  type PRCommentGroup
} from '../../../../../../shared/source-control/review-comments/pr-comment-groups'
import {
  getPRCommentGroupActionState,
  isPRCommentGroupQueueableForAI,
  isPRCommentGroupSentWithAll,
  partitionPRCommentGroupsForTriage,
  sortPRCommentGroupsByRecency
} from '@/lib/source-control/review/comments/pr-comment-action-state'
import { getPRCommentPresentationClasses } from './pr-comment-presentation'
import type {
  GitHubReactionContent,
  PRComment
} from '../../../../../../shared/github/comments/comment-types'
import {
  RightPanelCommentComposer,
  type RightPanelCommentSubmitResult
} from './right-panel-comment-composer'
import {
  usePRCommentsListSelection,
  type PRCommentsListSelectionClearRequest
} from './pr-comments-list-selection'
import { usePRBotAuthorOverrides } from '@/lib/source-control/review/pr-bot-author-overrides'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { checksPanelReviewStableKey } from './pr-comments-ai-launch-ack'
import {
  discardBlankReviewTexts,
  useHasUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { PRCommentGroupView } from './comment-group'
import { useNow } from '@/lib/window-activity/use-now'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'

export type PRCommentsListDisplayMode = 'triage' | 'timeline'
export const PR_COMMENT_LIST_DISPLAY_MODES: PRCommentsListDisplayMode[] = ['triage', 'timeline']
export function getPRCommentsListDisplayModeLabel(
  mode: PRCommentsListDisplayMode,
  t: Translate = translate
): string {
  return mode === 'triage'
    ? t('auto.components.right.sidebar.checks.panel.content.8a621a2c4f', 'Grouped')
    : t('auto.components.right.sidebar.checks.panel.content.b13f85d75c', 'Timeline')
}

export type PRCommentsListProps = {
  imageUploadAddress?: GitHubImageIntake['address']
  editImageUploadAddress?: GitHubImageIntake['address']
  comments: PRComment[]
  /** Set when the last read failed; replaces the empty-list copy. */
  commentsError?: string | null
  commentsLoading: boolean
  reviewKind?: 'PR' | 'MR'
  commentsDisabled?: boolean
  commentsDisabledReason?: string
  selectionContextKey?: string
  selectionClearRequest?: PRCommentsListSelectionClearRequest | null
  resolveCommentsWithAIDisabled?: boolean
  resolveCommentsWithAIDisabledReason?: string
  onAddComment?: (body: string) => Promise<RightPanelCommentSubmitResult>
  onResolveSelectedCommentsWithAI?: (groups: PRCommentGroup[]) => void
  onReply?: (comment: PRComment, body: string) => Promise<RightPanelCommentSubmitResult>
  onResolve?: (threadId: string, resolve: boolean) => boolean | Promise<boolean>
  onEditComment?: (comment: PRComment, body: string) => Promise<boolean>
  onDeleteComment?: (comment: PRComment) => void | Promise<void>
  onSetReaction?: (
    comment: PRComment,
    content: GitHubReactionContent,
    reacted: boolean
  ) => Promise<boolean>
  onOpenLocation?: (path: string, line?: number) => void
}

export function useCommentsListState({
  imageUploadAddress,
  editImageUploadAddress,
  comments,
  commentsDisabled,
  commentsDisabledReason,
  selectionContextKey,
  selectionClearRequest,
  onAddComment,
  onReply,
  onResolve,
  onEditComment,
  onDeleteComment,
  onSetReaction,
  onResolveSelectedCommentsWithAI,
  onOpenLocation
}: PRCommentsListProps) {
  const t = useTranslate()
  function findVerticalScrollParent(element: HTMLElement): HTMLElement | null {
    let parent = element.parentElement
    while (parent) {
      const style = window.getComputedStyle(parent)
      const canScroll = style.overflowY === 'auto' || style.overflowY === 'scroll'
      if (canScroll && parent.scrollHeight > parent.clientHeight) {
        return parent
      }
      parent = parent.parentElement
    }
    return null
  }

  function scrollElementBottomIntoView(element: HTMLElement): void {
    const scrollParent = findVerticalScrollParent(element)
    if (!scrollParent) {
      element.scrollIntoView({ block: 'end', behavior: motionSafeScrollBehavior() })
      return
    }

    const padding = 8
    const parentRect = scrollParent.getBoundingClientRect()
    const elementRect = element.getBoundingClientRect()
    const bottomOverflow = elementRect.bottom - parentRect.bottom + padding
    if (bottomOverflow > 0) {
      scrollParent.scrollTo({
        top: scrollParent.scrollTop + bottomOverflow,
        behavior: motionSafeScrollBehavior()
      })
      return
    }

    const topOverflow = elementRect.top - parentRect.top - padding
    if (topOverflow < 0) {
      scrollParent.scrollTo({
        top: Math.max(0, scrollParent.scrollTop + topOverflow),
        behavior: motionSafeScrollBehavior()
      })
    }
  }

  const presentation = React.useMemo(() => getPRCommentPresentationClasses(), [])
  const now = useNow(60_000, comments.length > 0)
  const [commentFilter, setCommentFilter] = useState<PRCommentAudienceFilter>('all')
  const [displayMode, setDisplayMode] = useState<PRCommentsListDisplayMode>('triage')
  const [replyingCommentId, setReplyingCommentId] = useState<number | null>(null)
  const reviewKey = checksPanelReviewStableKey(selectionContextKey ?? '')
  const [addingComment, setAddingComment] = useState<{ reviewKey: string } | null>(null)
  if (addingComment && addingComment.reviewKey !== reviewKey) {
    setAddingComment(null)
  }
  const addCommentDraftKey = `${reviewKey}::add`
  const hasUnsentComment = useHasUnsentReviewText(addCommentDraftKey)
  const isAddingComment = addingComment !== null || hasUnsentComment
  const addCommentSurfaceRef = useRef<HTMLDivElement>(null)
  const shouldScrollAddCommentRef = useRef(false)
  const botAuthorOverrides = usePRBotAuthorOverrides()
  const commentCounts = React.useMemo(
    () => getPRCommentAudienceCounts(comments, botAuthorOverrides),
    [botAuthorOverrides, comments]
  )
  const {
    isSelectingForAI,
    selectedGroupIds,
    selectableGroups,
    selectableGroupsById,
    selectedGroups,
    addGroupToSelection,
    clearSelection,
    toggleGroupSelection
  } = usePRCommentsListSelection(comments, selectionContextKey, selectionClearRequest)
  const visibleComments = React.useMemo(
    () => filterPRCommentsByAudience(comments, commentFilter, botAuthorOverrides),
    [botAuthorOverrides, commentFilter, comments]
  )
  const groups = React.useMemo(() => groupPRComments(visibleComments), [visibleComments])
  const triageGroups = React.useMemo(
    () => partitionPRCommentGroupsForTriage(sortPRCommentGroupsByRecency(groups, 'newest-first')),
    [groups]
  )
  const timelineGroups = React.useMemo(() => sortPRCommentGroupsByRecency(groups), [groups])
  const canShowResolveWithAI = Boolean(
    onResolveSelectedCommentsWithAI && selectableGroups.length > 0
  )
  const sendAllGroups = React.useMemo(
    () => selectableGroups.filter(isPRCommentGroupSentWithAll),
    [selectableGroups]
  )
  const selectedCommentQueueCount = selectedGroups.length

  useEffect(() => {
    if (!isAddingComment || !shouldScrollAddCommentRef.current) {
      return
    }
    shouldScrollAddCommentRef.current = false
    let secondFrame: number | null = null
    const scrollComposerIntoView = (): void => {
      const surface = addCommentSurfaceRef.current
      if (surface) {
        scrollElementBottomIntoView(surface)
      }
    }
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(scrollComposerIntoView)
    })
    // Wait for separate expand/focus layout passes so scrolling uses the composer's final height.
    const settledTimer = window.setTimeout(scrollComposerIntoView, 120)
    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame !== null) {
        window.cancelAnimationFrame(secondFrame)
      }
      window.clearTimeout(settledTimer)
    }
  }, [isAddingComment])

  const startAddComment = useCallback(() => {
    shouldScrollAddCommentRef.current = true
    setAddingComment({ reviewKey })
    // Already open: go to it.
    addCommentSurfaceRef.current?.querySelector('textarea')?.focus()
  }, [reviewKey])

  const cancelAddComment = useCallback(() => {
    shouldScrollAddCommentRef.current = false
    // A send that ends late must not close a box opened after it.
    setAddingComment((current) => (current === addingComment ? null : current))
  }, [addingComment])

  const renderSelectionControl = (group: PRCommentGroup): React.ReactNode => {
    if (!isSelectingForAI || !selectableGroupsById.has(getPRCommentGroupId(group))) {
      return null
    }
    const groupId = getPRCommentGroupId(group)
    const checked = selectedGroupIds.has(groupId)
    return (
      <Checkbox
        aria-label={t(
          'auto.components.right.sidebar.checks.panel.content.5dc3af25c0',
          'Select comment'
        )}
        checked={checked}
        onCheckedChange={(value) => toggleGroupSelection(groupId, value === true)}
        className="shrink-0"
      />
    )
  }

  const startReply = (commentId: number): void => {
    discardBlankReviewTexts(`${reviewKey}::reply:`)
    setReplyingCommentId(commentId)
  }

  const renderCommentGroup = (group: PRCommentGroup): React.JSX.Element => {
    const groupId = getPRCommentGroupId(group)
    const actionState = getPRCommentGroupActionState(group)
    const isQueued = selectedGroupIds.has(groupId)
    const canQueue =
      canShowResolveWithAI &&
      !isQueued &&
      isPRCommentGroupQueueableForAI(group) &&
      selectableGroupsById.has(groupId) &&
      !isSelectingForAI
    return (
      <PRCommentGroupView
        imageUploadAddress={imageUploadAddress}
        editImageUploadAddress={editImageUploadAddress}
        key={groupId}
        reviewKey={reviewKey}
        group={group}
        botAuthorOverrides={botAuthorOverrides}
        replyingCommentId={replyingCommentId}
        selectionControl={renderSelectionControl(group)}
        actionState={actionState}
        isQueued={isQueued}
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
        onQueueForAgent={canQueue ? () => addGroupToSelection(groupId) : undefined}
        onOpenLocation={onOpenLocation}
      />
    )
  }
  const renderAddCommentComposer = (empty: boolean, comfortable = false): React.JSX.Element => (
    <div
      ref={addCommentSurfaceRef}
      className={cn(
        comfortable ? 'px-3 pb-4' : empty ? 'px-3 py-2' : 'border-t border-border px-3 py-2'
      )}
    >
      <RightPanelCommentComposer
        key={addCommentDraftKey}
        draftKey={addCommentDraftKey}
        comfortable={comfortable}
        imageUploadAddress={imageUploadAddress}
        placeholder={
          empty
            ? t(
                'auto.components.right.sidebar.checks.panel.content.ea9fd5ed6a',
                'Start conversation...'
              )
            : t('auto.components.right.sidebar.checks.panel.content.3fff651d32', 'Add a PR comment')
        }
        submitLabel={t('auto.components.right.sidebar.checks.panel.content.sendComment', 'Send')}
        autoFocus={addingComment !== null}
        disabled={commentsDisabled}
        disabledReason={commentsDisabledReason}
        onCancel={cancelAddComment}
        onSubmit={
          onAddComment ??
          (async () => ({
            ok: false,
            error: t(
              'auto.components.right.sidebar.checks.panel.content.b37ebdc51c',
              'Commenting unavailable.'
            )
          }))
        }
      />
    </div>
  )

  return {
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
    selectedGroupIds,
    selectableGroupsById,
    toggleGroupSelection,
    selectedGroups,
    selectedCommentQueueCount,
    clearSelection,
    visibleComments,
    groups,
    triageGroups,
    timelineGroups,
    canShowResolveWithAI,
    startAddComment,
    renderCommentGroup,
    renderAddCommentComposer,
    now
  }
}
