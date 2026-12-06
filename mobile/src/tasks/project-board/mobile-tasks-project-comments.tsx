import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { StyleSheet } from 'react-native'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { pressFillStyle } from '../../ui/press'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import { DetailMutedText, renderCommentReactions } from '../item-detail/mobile-tasks-detail-parts'
import type { ReactNode } from 'react'
import type { Translate } from '../../i18n/mobile-i18n'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { X } from 'lucide-react-native'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import {
  discussionSummary,
  detailCommentGroupId,
  detailCommentGroupRoot,
  detailCommentGroupCount,
  isResolvedDetailCommentGroup,
  commentAuthor,
  commentSourceLabel,
  commentDate
} from '../item-detail/mobile-tasks-item-comments'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import { SHOW_MOBILE_COMMENT_THREAD_TOOLS } from '../task-list/mobile-tasks-options'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'

function resolvedCommentCountLabel(t: Translate, count: number): string {
  return count === 1
    ? t('tasks.projectComments.comments_one', '{{count}} comment', { count })
    : t('tasks.projectComments.comments_other', '{{count}} comments', { count })
}

export function renderMobileTasksProjectComments(model: ConnectionPresentationModel) {
  const {
    uiColors,
    t,
    addProjectRowComment,
    deleteProjectRowComment,
    expandedResolvedCommentGroups,
    itemReplyDrafts,
    projectCommentDraft,
    projectDetailCommentGroups,
    projectEditingCommentDraft,
    projectEditingCommentId,
    projectMutating,
    projectRowDetail,
    projectRowItem,
    renderCommentComposer,
    replyToProjectGitHubComment,
    setExpandedResolvedCommentGroups,
    setItemReplyDrafts,
    setProjectCommentDraft,
    setProjectEditingCommentDraft,
    setProjectEditingCommentId,
    toggleProjectGitHubReviewThread,
    updateProjectRowComment
  } = model
  if (!projectRowItem) {
    return null
  }
  return projectRowDetail?.provider === 'github' ? (
    <View className="gap-2">
      <View className="-mx-4">
        <MobileTaskListHeader
          first
          title={t('tasks.projectComments.discussion', 'Discussion')}
          trailing={discussionSummary(t, projectRowDetail.comments.length)}
        />
      </View>
      {projectRowDetail.comments.length === 0 ? (
        <DetailMutedText>{t('tasks.projectComments.noComments', 'No comments.')}</DetailMutedText>
      ) : (
        projectDetailCommentGroups.map((group) => {
          const groupId = detailCommentGroupId(group)
          const root = detailCommentGroupRoot(group)
          const count = detailCommentGroupCount(group)
          const isCollapsedResolved =
            isResolvedDetailCommentGroup(group) && !expandedResolvedCommentGroups.has(groupId)
          if (isCollapsedResolved) {
            return (
              <Pressable
                key={groupId}
                onPress={() =>
                  setExpandedResolvedCommentGroups((current) => {
                    const next = new Set(current)
                    next.add(groupId)
                    return next
                  })
                }
              >
                {({ pressed }) => (
                  <MotionSurface
                    className="flex-row items-center gap-2 rounded-md px-3 py-2"
                    style={pressFillStyle(pressed, uiColors.fillPressed, uiColors.fill)}
                  >
                    <Text
                      variant="subhead"
                      tone="muted"
                      numberOfLines={1}
                      className="min-w-0 flex-1"
                    >
                      {group.kind === 'thread'
                        ? t(
                            'tasks.projectComments.resolvedThreadBy',
                            'Resolved thread by {{author}}',
                            {
                              author: commentAuthor(root)
                            }
                          )
                        : t(
                            'tasks.projectComments.resolvedCommentBy',
                            'Resolved comment by {{author}}',
                            {
                              author: commentAuthor(root)
                            }
                          )}
                    </Text>
                    <Text variant="footnote" tone="brand">
                      {count > 1
                        ? resolvedCommentCountLabel(t, count)
                        : t('tasks.projectComments.show', 'Show')}
                    </Text>
                  </MotionSurface>
                )}
              </Pressable>
            )
          }

          const renderProjectComment = (
            comment: DetailComment,
            options: { nested?: boolean } = {}
          ): ReactNode => {
            const commentId = String(comment.id)
            const isEditingComment =
              SHOW_MOBILE_COMMENT_THREAD_TOOLS && projectEditingCommentId === commentId
            return (
              <View
                key={commentId}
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
                <Text variant="caption" tone="muted" numberOfLines={1}>
                  {commentSourceLabel(comment)}
                </Text>
                <Text variant="footnote" tone="muted">
                  {commentAuthor(comment)}
                  {commentDate(comment.createdAt) ? ` · ${commentDate(comment.createdAt)}` : ''}
                </Text>
                {isEditingComment ? (
                  <MessageBox
                    value={projectEditingCommentDraft}
                    onChangeText={setProjectEditingCommentDraft}
                    placeholder={t('tasks.projectComments.editComment', 'Edit comment')}
                    onSend={() => void updateProjectRowComment(projectRowItem, comment)}
                    canSend={!projectMutating && projectEditingCommentDraft.trim().length > 0}
                    sendAccessibilityLabel={t('common.save', 'Save')}
                    trailing={
                      <IconButton
                        icon={X}
                        accessibilityLabel={t('common.cancel', 'Cancel')}
                        disabled={projectMutating}
                        onPress={() => {
                          setProjectEditingCommentId(null)
                          setProjectEditingCommentDraft('')
                        }}
                      />
                    }
                  />
                ) : (
                  <>
                    <MobileMarkdown content={comment.body} autoLoadRemoteImages />
                    {renderCommentReactions(comment)}
                    {SHOW_MOBILE_COMMENT_THREAD_TOOLS ? (
                      <>
                        <MessageBox
                          value={itemReplyDrafts[commentId] ?? ''}
                          onChangeText={(next) =>
                            setItemReplyDrafts((current) => ({
                              ...current,
                              [commentId]: next
                            }))
                          }
                          placeholder={t('tasks.projectComments.reply', 'Reply')}
                          onSend={() => void replyToProjectGitHubComment(projectRowItem, comment)}
                          canSend={!projectMutating && !!(itemReplyDrafts[commentId] ?? '').trim()}
                          sendAccessibilityLabel={t('tasks.projectComments.reply', 'Reply')}
                        />
                        <View className="mt-2 flex-row flex-wrap items-center gap-1">
                          {projectRowType(projectRowItem) === 'pr' && comment.threadId ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              label={
                                comment.isResolved
                                  ? t('tasks.projectComments.reopenThread', 'Reopen thread')
                                  : t('tasks.projectComments.resolveThread', 'Resolve thread')
                              }
                              disabled={projectMutating}
                              onPress={() =>
                                void toggleProjectGitHubReviewThread(projectRowItem, comment)
                              }
                            />
                          ) : null}
                          <Button
                            size="sm"
                            variant="secondary"
                            label={t('common.edit', 'Edit')}
                            disabled={projectMutating}
                            onPress={() => {
                              setProjectEditingCommentId(commentId)
                              setProjectEditingCommentDraft(comment.body)
                            }}
                          />
                          <Button
                            size="sm"
                            variant="destructive"
                            label={t('common.delete', 'Delete')}
                            disabled={projectMutating}
                            onPress={() => void deleteProjectRowComment(projectRowItem, comment)}
                          />
                        </View>
                      </>
                    ) : null}
                  </>
                )}
              </View>
            )
          }

          return (
            <View key={groupId} className="gap-1">
              {group.kind === 'thread'
                ? [
                    renderProjectComment(group.root),
                    ...group.replies.map((reply) => renderProjectComment(reply, { nested: true }))
                  ]
                : renderProjectComment(group.comment)}
            </View>
          )
        })
      )}
      {renderCommentComposer({
        value: projectCommentDraft,
        onChangeText: setProjectCommentDraft,
        disabled: projectMutating,
        onSubmit: () => void addProjectRowComment(projectRowItem)
      })}
    </View>
  ) : null
}
