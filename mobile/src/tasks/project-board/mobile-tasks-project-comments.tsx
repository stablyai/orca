import { hiddenCommentLabel } from '../../../../src/shared/github/comments/hidden-comment-label'
import type { ProjectRowSheetModel } from './project-row-sheet-model'
import { View, Text, Pressable } from 'react-native'
import type { ReactNode } from 'react'
import type { Translate } from '../../i18n/mobile-i18n'
import { pressedStyle } from '../../theme/mobile-theme'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import {
  discussionSummary,
  detailCommentGroupId,
  detailCommentGroupRoot,
  detailCommentGroupCount,
  isResolvedDetailCommentGroup,
  commentAuthor,
  commentSourceLabel,
  renderCommentReactions
} from '../item-detail/mobile-tasks-item-comments'
import { TaskCommentAge } from '../item-detail/use-mobile-tasks-detail-comment-renderers'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'

function resolvedCommentCountLabel(t: Translate, count: number): string {
  return count === 1
    ? t('tasks.projectComments.comments_one', '{{count}} comment', { count })
    : t('tasks.projectComments.comments_other', '{{count}} comments', { count })
}

export function renderMobileTasksProjectComments(model: ProjectRowSheetModel) {
  const {
    styles,
    t,
    addProjectRowComment,
    expandedResolvedCommentGroups,
    projectCommentDraft,
    projectDetailCommentGroups,
    projectMutating,
    projectRowDetail,
    projectRowItem,
    renderCommentComposer,
    setExpandedResolvedCommentGroups,
    setProjectCommentDraft
  } = model
  if (!projectRowItem) {
    return null
  }
  return projectRowDetail?.provider === 'github' ? (
    <View style={styles.detailSection}>
      <View style={styles.detailSectionHeader}>
        <Text style={styles.detailSectionTitle}>
          {t('tasks.projectComments.discussion', 'Discussion')}
        </Text>
        <Text style={styles.detailSectionMeta}>
          {discussionSummary(t, projectRowDetail.comments.length)}
        </Text>
      </View>
      {projectRowDetail.comments.length === 0 ? (
        <Text style={styles.detailMuted}>
          {t('tasks.projectComments.noComments', 'No comments.')}
        </Text>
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
                style={({ pressed }) => [styles.resolvedCommentSummary, pressed && pressedStyle]}
                onPress={() =>
                  setExpandedResolvedCommentGroups((current) => {
                    const next = new Set(current)
                    next.add(groupId)
                    return next
                  })
                }
              >
                <Text style={styles.resolvedCommentTitle} numberOfLines={1}>
                  {group.kind === 'thread'
                    ? t('tasks.projectComments.resolvedThreadBy', 'Resolved thread by {{author}}', {
                        author: commentAuthor(root, t)
                      })
                    : root.hiddenReason
                      ? hiddenCommentLabel(root.hiddenReason, commentAuthor(root, t), t)
                      : t(
                          'tasks.projectComments.resolvedCommentBy',
                          'Resolved comment by {{author}}',
                          {
                            author: commentAuthor(root, t)
                          }
                        )}
                </Text>
                <Text style={styles.detailSectionMeta}>
                  {count > 1
                    ? resolvedCommentCountLabel(t, count)
                    : t('tasks.projectComments.show', 'Show')}
                </Text>
              </Pressable>
            )
          }

          const renderProjectComment = (
            comment: DetailComment,
            options: { nested?: boolean } = {}
          ): ReactNode => (
            <View
              key={String(comment.id)}
              style={[
                styles.commentBlock,
                options.nested && styles.commentReplyBlock,
                comment.isResolved && styles.commentResolvedBlock
              ]}
            >
              <Text style={styles.commentSource} numberOfLines={1}>
                {commentSourceLabel(comment, t)}
              </Text>
              <Text style={styles.commentMeta}>
                {commentAuthor(comment, t)}
                <TaskCommentAge at={comment.createdAt ?? ''} />
              </Text>
              <MobileMarkdown
                content={comment.body}
                autoLoadRemoteImages
                imageUrls={comment.bodyImageUrls}
              />
              {renderCommentReactions(styles, comment)}
            </View>
          )

          return (
            <View key={groupId} style={styles.commentThreadGroup}>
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
