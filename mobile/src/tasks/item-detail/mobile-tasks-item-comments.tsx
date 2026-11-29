import type { ReactNode } from 'react'
import { View, Text } from 'react-native'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { gitLabTodoTargetLabel } from './mobile-tasks-item-mapping'
import { COMMENT_REACTION_EMOJI } from '../task-list/mobile-tasks-options'
import type { DetailCommentGroup } from '../mobile-tasks-view-state-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import type { MobileTasksStyles } from '../mobile-tasks-legacy-styles'

export function taskKindLabel(item: TaskItem, t: Translate = translate): string {
  if (item.provider === 'github' || item.provider === 'gitea') {
    return item.source.type === 'pr'
      ? t('tasks.projectDetailDrawer.pullRequest', 'Pull request')
      : t('tasks.projectDetailDrawer.issue', 'Issue')
  }
  if (item.provider === 'gitlab') {
    return item.source.type === 'mr'
      ? t('sourceControl.hubTab.mergeRequest', 'Merge request')
      : t('tasks.projectDetailDrawer.issue', 'Issue')
  }
  if (item.provider === 'gitlabTodo') {
    return t('tasks.itemComments.gitlabTodoKind', '{{target}} todo', {
      target: gitLabTodoTargetLabel(item.source, t)
    })
  }
  if (item.provider === 'jira') {
    return t('hostScreen.workspaceOptionControls.jiraIssue', 'Jira issue')
  }
  return t('tasks.itemComments.linearTicket', 'Linear ticket')
}

export function taskExternalOpenLabel(item: TaskItem, t: Translate = translate): string {
  if (item.provider === 'github') {
    return t('tasks.projectDetailDrawer.openInGitHub', 'Open in GitHub')
  }
  if (item.provider === 'gitlab' || item.provider === 'gitlabTodo') {
    return t('tasks.itemComments.openInGitLab', 'Open in GitLab')
  }
  if (item.provider === 'jira') {
    return t('tasks.itemComments.openInJira', 'Open in Jira')
  }
  if (item.provider === 'gitea') {
    return t('tasks.itemComments.openInGitea', 'Open in Gitea')
  }
  return t('tasks.itemComments.openInLinear', 'Open in Linear')
}

export function taskStatusActionLabel(item: TaskItem, t: Translate = translate): string {
  if (item.provider === 'github' || item.provider === 'gitea') {
    const reopen = item.source.state === 'closed'
    if (item.source.type === 'pr') {
      return reopen
        ? t('tasks.itemComments.reopenPullRequest', 'Reopen pull request')
        : t('tasks.itemComments.closePullRequest', 'Close pull request')
    }
    return reopen
      ? t('tasks.itemComments.reopenIssue', 'Reopen issue')
      : t('tasks.itemComments.closeIssue', 'Close issue')
  }
  if (item.provider === 'gitlab') {
    const reopen = item.source.state === 'closed'
    if (item.source.type === 'mr') {
      return reopen
        ? t('tasks.itemComments.reopenMergeRequest', 'Reopen merge request')
        : t('tasks.itemComments.closeMergeRequest', 'Close merge request')
    }
    return reopen
      ? t('tasks.itemComments.reopenIssue', 'Reopen issue')
      : t('tasks.itemComments.closeIssue', 'Close issue')
  }
  return ''
}

export function isGitHubPrMergeBlocked(item: Extract<TaskItem, { provider: 'github' }>): boolean {
  return item.source.type === 'pr' && item.source.mergeable === 'CONFLICTING'
}

// Omit t for posted @mentions so external replies never localize 'unknown'.
export function commentAuthor(comment: DetailComment, t?: Translate): string {
  return (
    comment.author ??
    comment.user?.displayName ??
    (t ? t('pullRequest.prCheckDetailContent.unknown', 'unknown') : 'unknown')
  )
}

export function commentDate(value: string | undefined): string {
  if (!value) {
    return ''
  }
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toLocaleDateString() : ''
}

export function formatDurationSeconds(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return ''
  }
  const seconds = Math.max(0, Math.floor(value))
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  }
  return `${seconds}s`
}

export function commentSourceLabel(comment: DetailComment, t: Translate = translate): string {
  if (comment.path) {
    const line =
      typeof comment.line === 'number'
        ? typeof comment.startLine === 'number' && comment.startLine !== comment.line
          ? `${comment.startLine}-${comment.line}`
          : String(comment.line)
        : ''
    const location = line ? `${comment.path}:${line}` : comment.path
    const label = comment.isResolved
      ? t('tasks.itemComments.resolvedReview', 'Resolved review')
      : t('tasks.itemComments.review', 'Review')
    return `${label} · ${location}`
  }
  if (comment.threadId) {
    return comment.isResolved
      ? t('tasks.itemComments.resolvedReviewThread', 'Resolved review thread')
      : t('tasks.itemComments.reviewThread', 'Review thread')
  }
  return t('tasks.itemComments.topLevelComment', 'Top-level comment')
}

export function groupDetailComments(comments: DetailComment[]): DetailCommentGroup[] {
  const threads = new Map<string, { root: DetailComment; replies: DetailComment[] }>()
  const groups: DetailCommentGroup[] = []
  const emittedThreads = new Set<string>()

  for (const comment of comments) {
    if (!comment.threadId) {
      continue
    }
    const existing = threads.get(comment.threadId)
    if (existing) {
      existing.replies.push(comment)
    } else {
      threads.set(comment.threadId, { root: comment, replies: [] })
    }
  }

  for (const comment of comments) {
    if (!comment.threadId) {
      groups.push({ kind: 'standalone', comment })
      continue
    }
    if (emittedThreads.has(comment.threadId)) {
      continue
    }
    emittedThreads.add(comment.threadId)
    const thread = threads.get(comment.threadId)
    if (thread) {
      groups.push({ kind: 'thread', threadId: comment.threadId, ...thread })
    }
  }

  return groups
}

export function detailCommentGroupId(group: DetailCommentGroup): string {
  return group.kind === 'thread' ? `thread:${group.threadId}` : `comment:${group.comment.id}`
}

export function detailCommentGroupRoot(group: DetailCommentGroup): DetailComment {
  return group.kind === 'thread' ? group.root : group.comment
}

export function detailCommentGroupCount(group: DetailCommentGroup): number {
  return group.kind === 'thread' ? 1 + group.replies.length : 1
}

export function isResolvedDetailCommentGroup(group: DetailCommentGroup): boolean {
  return detailCommentGroupRoot(group).isResolved === true
}

export function discussionSummary(t: Translate, count: number): string {
  if (count === 0) {
    return t('tasks.itemComments.noComments', 'No comments yet')
  }
  return count === 1
    ? t('tasks.itemComments.oneComment', '1 comment')
    : t('tasks.itemComments.commentCount', '{{commentCount}} comments', {
        commentCount: count
      })
}

export function renderCommentReactions(
  styles: MobileTasksStyles,
  comment: DetailComment
): ReactNode {
  const reactions = (comment.reactions ?? []).filter((reaction) => reaction.count > 0)
  if (reactions.length === 0) {
    return null
  }
  return (
    <View style={styles.reactionRow}>
      {reactions.map((reaction) => (
        <View key={reaction.content} style={styles.reactionChip}>
          <Text style={styles.reactionText}>
            {COMMENT_REACTION_EMOJI[reaction.content ?? '']} {reaction.count}
          </Text>
        </View>
      ))}
    </View>
  )
}
