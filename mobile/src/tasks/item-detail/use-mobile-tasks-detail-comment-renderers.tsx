import type { DetailCommentRenderersModel } from './detail-comment-renderer-types'
import { renderCommentReactions } from './mobile-tasks-detail-parts'
import type { TaskCreateActionsModel } from '../task-list/use-mobile-tasks-task-create-actions'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { StyleSheet } from 'react-native'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { ReactNode } from 'react'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import type { DetailCommentGroup } from '../mobile-tasks-view-state-types'
import { SHOW_MOBILE_COMMENT_THREAD_TOOLS } from '../task-list/mobile-tasks-options'
import {
  commentAuthor,
  commentSourceLabel,
  detailCommentGroupCount,
  detailCommentGroupId,
  detailCommentGroupRoot,
  isResolvedDetailCommentGroup
} from './mobile-tasks-item-comments'
import { formatUpdatedAt } from './mobile-tasks-item-mapping'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export function useMobileTasksDetailCommentRenderers(
  model: TaskCreateActionsModel
): DetailCommentRenderersModel {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const {
    actionItem,
    detailPayload,
    expandedResolvedCommentGroups,
    itemReplyDrafts,
    mutatingStatus,
    replyToGitHubComment,
    setExpandedResolvedCommentGroups,
    setItemReplyDrafts,
    toggleGitHubReviewThread
  } = model
  const renderCommentComposer = (args: {
    value: string
    onChangeText: (next: string) => void
    onSubmit: () => void
    disabled?: boolean
  }): ReactNode => (
    <MessageBox
      value={args.value}
      onChangeText={args.onChangeText}
      placeholder={t('tasks.detailCommentRenderers.commentPlaceholder', 'Add a comment')}
      editable={!args.disabled}
      onSend={args.onSubmit}
      canSend={!args.disabled && args.value.trim().length > 0}
      sendAccessibilityLabel={t('tasks.detailCommentRenderers.sendComment', 'Send comment')}
    />
  )

  const renderDetailComment = (
    comment: DetailComment,
    options: { nested?: boolean } = {}
  ): ReactNode => (
    <View
      key={String(comment.id)}
      className={cn(
        'gap-0.5 pt-2',
        options.nested && 'ml-3 pl-2',
        comment.isResolved && 'opacity-50'
      )}
    >
      {/* A hairline over each comment; a reply also hangs off a hairline rule on its left. */}
      <View
        className="absolute top-0 right-0 left-0 bg-separator"
        style={{ height: StyleSheet.hairlineWidth }}
      />
      {options.nested ? (
        <View
          className="absolute top-0 bottom-0 left-0 bg-separator"
          style={{ width: StyleSheet.hairlineWidth }}
        />
      ) : null}
      {comment.path ? (
        // Only a review comment says where it sits; a plain comment needs no label.
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {commentSourceLabel(comment)}
        </Text>
      ) : null}
      <Text variant="footnote" tone="muted">
        <Text variant="footnote" weight="semibold">
          {commentAuthor(comment)}
        </Text>
        {formatUpdatedAt(comment.createdAt ?? '')
          ? ` · ${formatUpdatedAt(comment.createdAt ?? '')}`
          : ''}
      </Text>
      <MobileMarkdown content={comment.body} autoLoadRemoteImages />
      {renderCommentReactions(comment)}
      {SHOW_MOBILE_COMMENT_THREAD_TOOLS &&
      actionItem?.provider === 'github' &&
      detailPayload?.provider === 'github' ? (
        <View className="mt-2 gap-1">
          {SHOW_MOBILE_COMMENT_THREAD_TOOLS &&
          actionItem?.provider === 'github' &&
          detailPayload?.provider === 'github' ? (
            <>
              {actionItem.source.type === 'pr' && comment.threadId ? (
                <View className="items-start">
                  <Button
                    size="sm"
                    variant="secondary"
                    label={
                      comment.isResolved
                        ? t('tasks.detailCommentRenderers.reopenThread', 'Reopen thread')
                        : t('tasks.detailCommentRenderers.resolveThread', 'Resolve thread')
                    }
                    disabled={mutatingStatus}
                    onPress={() => void toggleGitHubReviewThread(actionItem, comment)}
                  />
                </View>
              ) : null}
              <MessageBox
                value={itemReplyDrafts[String(comment.id)] ?? ''}
                onChangeText={(next) =>
                  setItemReplyDrafts((current) => ({
                    ...current,
                    [String(comment.id)]: next
                  }))
                }
                placeholder={t('tasks.detailCommentRenderers.reply', 'Reply')}
                onSend={() => void replyToGitHubComment(actionItem, comment)}
                canSend={!mutatingStatus && !!(itemReplyDrafts[String(comment.id)] ?? '').trim()}
                sendAccessibilityLabel={t('tasks.detailCommentRenderers.reply', 'Reply')}
              />
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  )

  const renderDetailCommentGroup = (group: DetailCommentGroup): ReactNode => {
    const id = detailCommentGroupId(group)
    const root = detailCommentGroupRoot(group)
    const count = detailCommentGroupCount(group)
    const isCollapsedResolved =
      isResolvedDetailCommentGroup(group) && !expandedResolvedCommentGroups.has(id)

    if (isCollapsedResolved) {
      const countLabel =
        count === 1
          ? t('tasks.detailCommentRenderers.comments_one', '{{count}} comment', { count })
          : t('tasks.detailCommentRenderers.comments_other', '{{count}} comments', { count })
      return (
        <Pressable
          key={id}
          onPress={() =>
            setExpandedResolvedCommentGroups((current) => {
              const next = new Set(current)
              next.add(id)
              return next
            })
          }
        >
          {({ pressed }) => (
            <MotionSurface
              className="flex-row items-center gap-2 rounded-md px-3 py-2"
              style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
            >
              <Text variant="subhead" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
                {group.kind === 'thread'
                  ? t(
                      'tasks.detailCommentRenderers.resolvedThreadBy',
                      'Resolved thread by {{author}}',
                      {
                        author: commentAuthor(root)
                      }
                    )
                  : t(
                      'tasks.detailCommentRenderers.resolvedCommentBy',
                      'Resolved comment by {{author}}',
                      {
                        author: commentAuthor(root)
                      }
                    )}
              </Text>
              <Text variant="footnote" tone="brand">
                {count > 1 ? countLabel : t('tasks.detailCommentRenderers.show', 'Show')}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      )
    }

    return (
      <View key={id} className="gap-1">
        {group.kind === 'thread'
          ? [
              renderDetailComment(group.root),
              ...group.replies.map((reply) => renderDetailComment(reply, { nested: true }))
            ]
          : renderDetailComment(group.comment)}
      </View>
    )
  }
  return {
    ...model,
    renderCommentComposer,
    renderDetailComment,
    renderDetailCommentGroup
  }
}
