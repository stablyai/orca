import React from 'react'
import {
  CheckCircle2,
  CircleDot,
  CircleX,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  Link2,
  MessageSquare,
  MoveRight,
  Tag,
  UserMinus,
  UserPlus,
  Users
} from 'lucide-react'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { getReviewStateTone } from '@/components/github/review-state-presentation'
import type {
  GitHubIssueTimelineItem,
  GitHubIssueTimelineTarget
} from '../../../../../shared/github/comments/comment-types'
import { Trans } from 'react-i18next'
import { i18n, translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { getTimelineTargetLabel } from './issue-conversation-entries'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'

export function renderTimelineTarget(
  target: GitHubIssueTimelineTarget | undefined,
  t?: Translate
): React.JSX.Element | null {
  if (!target) {
    return null
  }
  return (
    <button
      key={target.url}
      type="button"
      className="min-w-0 truncate font-medium text-foreground underline underline-offset-2 hover:text-muted-foreground"
      title={getTimelineTargetLabel(target, t)}
      onClick={(event) => openAppHttpLink(target.url, { event })}
    >
      {getTimelineTargetLabel(target, t)}
    </button>
  )
}

function getMovedTimelineTemplate(
  activity: GitHubIssueTimelineItem,
  t: Translate = translate
): string {
  const hasFrom = Boolean(activity.previousColumnName)
  const hasTo = Boolean(activity.columnName)
  const hasProject = Boolean(activity.projectName)
  if (hasFrom && hasTo) {
    return hasProject
      ? t(
          'auto.components.GitHubItemDialog.timeline.movedFromToInProject',
          '<actor/> moved this from <from/> to <to/> in <project/>'
        )
      : t(
          'auto.components.GitHubItemDialog.timeline.movedFromTo',
          '<actor/> moved this from <from/> to <to/>'
        )
  }
  if (hasTo) {
    return hasProject
      ? t(
          'auto.components.GitHubItemDialog.timeline.movedToInProject',
          '<actor/> moved this to <to/> in <project/>'
        )
      : t('auto.components.GitHubItemDialog.timeline.movedTo', '<actor/> moved this to <to/>')
  }
  if (hasFrom) {
    return hasProject
      ? t(
          'auto.components.GitHubItemDialog.timeline.movedFromInProject',
          '<actor/> moved this from <from/> in <project/>'
        )
      : t('auto.components.GitHubItemDialog.timeline.movedFrom', '<actor/> moved this from <from/>')
  }
  return hasProject
    ? t(
        'auto.components.GitHubItemDialog.timeline.movedInProject',
        '<actor/> moved this in <project/>'
      )
    : t('auto.components.GitHubItemDialog.timeline.movedThis', '<actor/> moved this')
}

function getClosedTimelineTemplate(
  activity: GitHubIssueTimelineItem,
  t: Translate = translate
): string {
  const hasCloser = Boolean(activity.closer)
  if (activity.stateReason === 'completed') {
    return hasCloser
      ? t(
          'auto.components.GitHubItemDialog.timeline.closedCompletedIn',
          '<actor/> closed this as completed in <target/>'
        )
      : t(
          'auto.components.GitHubItemDialog.timeline.closedCompleted',
          '<actor/> closed this as completed'
        )
  }
  if (activity.stateReason === 'not_planned') {
    return hasCloser
      ? t(
          'auto.components.GitHubItemDialog.timeline.closedNotPlannedIn',
          '<actor/> closed this as not planned in <target/>'
        )
      : t(
          'auto.components.GitHubItemDialog.timeline.closedNotPlanned',
          '<actor/> closed this as not planned'
        )
  }
  return hasCloser
    ? t('auto.components.GitHubItemDialog.timeline.closedIn', '<actor/> closed this in <target/>')
    : t('auto.components.GitHubItemDialog.timeline.closedThis', '<actor/> closed this')
}

function getReviewedTimelineTemplate(
  activity: GitHubIssueTimelineItem,
  t: Translate = translate
): string {
  if (activity.reviewState === 'approved') {
    return t(
      'auto.components.GitHubItemDialog.timeline.approvedChanges',
      '<actor/> approved these changes'
    )
  }
  if (activity.reviewState === 'changes_requested') {
    return t(
      'auto.components.GitHubItemDialog.timeline.requestedChanges',
      '<actor/> requested changes'
    )
  }
  if (activity.reviewState === 'dismissed') {
    return t(
      'auto.components.GitHubItemDialog.timeline.dismissedReview',
      '<actor/> dismissed a review'
    )
  }
  return t('auto.components.GitHubItemDialog.timeline.reviewedThis', '<actor/> reviewed')
}

function getTimelineActivityTemplate(
  activity: GitHubIssueTimelineItem,
  t: Translate = translate
): string {
  switch (activity.event) {
    case 'assigned':
      return t(
        'auto.components.GitHubItemDialog.timeline.assignedUser',
        '<actor/> assigned <assignee/>'
      )
    case 'unassigned':
      return t(
        'auto.components.GitHubItemDialog.timeline.unassignedUser',
        '<actor/> unassigned <assignee/>'
      )
    case 'mentioned':
    case 'cross-referenced':
      return activity.source
        ? t(
            'auto.components.GitHubItemDialog.timeline.mentionedIn',
            '<actor/> mentioned this in <target/>'
          )
        : t('auto.components.GitHubItemDialog.timeline.mentionedThis', '<actor/> mentioned this')
    case 'closed':
      return getClosedTimelineTemplate(activity, t)
    case 'reopened':
      return t('auto.components.GitHubItemDialog.timeline.reopenedThis', '<actor/> reopened this')
    case 'moved_columns_in_project':
      return getMovedTimelineTemplate(activity, t)
    case 'committed':
      return activity.commitSha
        ? t(
            'auto.components.GitHubItemDialog.timeline.committedSha',
            '<actor/> pushed commit <sha/>'
          )
        : t('auto.components.GitHubItemDialog.timeline.committed', '<actor/> pushed a commit')
    case 'review_requested':
      return activity.requestedReviewer
        ? t(
            'auto.components.GitHubItemDialog.timeline.reviewRequestedFrom',
            '<actor/> requested review from <reviewer/>'
          )
        : t(
            'auto.components.GitHubItemDialog.timeline.reviewRequested',
            '<actor/> requested a review'
          )
    case 'reviewed':
      return getReviewedTimelineTemplate(activity, t)
    case 'merged':
      return activity.commitSha
        ? t(
            'auto.components.GitHubItemDialog.timeline.mergedCommit',
            '<actor/> merged commit <sha/>'
          )
        : t('auto.components.GitHubItemDialog.timeline.mergedThis', '<actor/> merged this')
    case 'ready_for_review':
      return t(
        'auto.components.GitHubItemDialog.timeline.readyForReview',
        '<actor/> marked this ready for review'
      )
    case 'convert_to_draft':
      return t(
        'auto.components.GitHubItemDialog.timeline.convertToDraft',
        '<actor/> converted this to draft'
      )
    case 'head_ref_force_pushed':
      return activity.commitSha
        ? t(
            'auto.components.GitHubItemDialog.timeline.forcePushedSha',
            '<actor/> force-pushed <sha/>'
          )
        : t('auto.components.GitHubItemDialog.timeline.forcePushed', '<actor/> force-pushed')
    case 'labeled':
      return activity.labelName
        ? t(
            'auto.components.GitHubItemDialog.timeline.addedLabel',
            '<actor/> added the label <label/>'
          )
        : t('auto.components.GitHubItemDialog.timeline.addedALabel', '<actor/> added a label')
  }
}

export function renderCommitSha(
  commitSha: string | undefined,
  commitMessage?: string,
  commitUrl?: string
): React.ReactElement {
  const shortSha = commitSha ? commitSha.slice(0, 7) : ''
  const title = commitMessage ?? commitSha
  return commitUrl && shortSha ? (
    <button
      type="button"
      title={title}
      onClick={(event) => openAppHttpLink(commitUrl, { event })}
      className="font-mono text-[11px] font-medium text-foreground underline underline-offset-2 hover:text-muted-foreground"
    >
      {shortSha}
    </button>
  ) : (
    <span title={title} className="font-mono text-[11px] font-medium text-foreground">
      {shortSha}
    </span>
  )
}

export function renderTimelineActivityMessage(
  activity: GitHubIssueTimelineItem,
  t: Translate = translate
): React.ReactNode {
  const emphasis = 'font-medium text-foreground'
  return (
    <Trans
      i18n={i18n}
      defaults={getTimelineActivityTemplate(activity, t)}
      components={{
        actor: <span className={emphasis}>{activity.actor}</span>,
        assignee: (
          <span className={emphasis}>
            {activity.assignee ?? t('auto.components.GitHubItemDialog.timeline.someone', 'someone')}
          </span>
        ),
        reviewer: <span className={emphasis}>{activity.requestedReviewer}</span>,
        sha: renderCommitSha(activity.commitSha, activity.commitMessage, activity.commitUrl),
        label: (
          <span className="inline-flex items-center rounded-full border border-border/60 bg-secondary/70 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
            {activity.labelName}
          </span>
        ),
        target: renderTimelineTarget(
          activity.event === 'closed' ? activity.closer : activity.source,
          t
        ) ?? <span />,
        from: <span className={emphasis}>{activity.previousColumnName}</span>,
        to: <span className={emphasis}>{activity.columnName}</span>,
        project: <span className={emphasis}>{activity.projectName}</span>
      }}
    />
  )
}

const EVENT_VISUALS: Partial<
  Record<
    GitHubIssueTimelineItem['event'],
    { Icon: React.ComponentType<{ className?: string }>; toneClass?: string }
  >
> = {
  assigned: { Icon: UserPlus },
  unassigned: { Icon: UserMinus },
  closed: { Icon: CheckCircle2 },
  reopened: { Icon: CircleDot, toneClass: getReviewStateTone('open') },
  moved_columns_in_project: { Icon: MoveRight },
  committed: { Icon: GitCommitHorizontal },
  head_ref_force_pushed: { Icon: GitCommitHorizontal },
  review_requested: { Icon: Users },
  merged: { Icon: GitMerge, toneClass: getReviewStateTone('merged') },
  ready_for_review: { Icon: GitPullRequest, toneClass: getReviewStateTone('open') },
  convert_to_draft: { Icon: GitPullRequestDraft, toneClass: getReviewStateTone('draft') },
  labeled: { Icon: Tag }
}

export function getTimelineActivityVisual(activity: GitHubIssueTimelineItem): {
  Icon: React.ComponentType<{ className?: string }>
  toneClass?: string
} {
  if (activity.event === 'reviewed') {
    if (activity.reviewState === 'approved') {
      return { Icon: CheckCircle2, toneClass: 'text-emerald-600 dark:text-emerald-400' }
    }
    if (activity.reviewState === 'changes_requested') {
      return { Icon: CircleX, toneClass: 'text-destructive' }
    }
    return { Icon: MessageSquare }
  }
  return EVENT_VISUALS[activity.event] ?? { Icon: Link2 }
}

export function renderTimelineActivity(
  activity: GitHubIssueTimelineItem,
  t?: Translate,
  intlLocale?: string
): React.JSX.Element {
  const { Icon, toneClass } = getTimelineActivityVisual(activity)
  return (
    <div
      key={`activity-${activity.id}`}
      className="flex min-w-0 items-start gap-3 rounded-md px-1 py-1.5 text-[13px] text-muted-foreground"
    >
      <span
        className={cn(
          'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted/30 text-muted-foreground',
          toneClass
        )}
      >
        <Icon className="size-3.5" />
      </span>
      {activity.actorAvatarUrl ? (
        <img src={activity.actorAvatarUrl} alt="" className="mt-1 size-5 shrink-0 rounded-full" />
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="contents">{renderTimelineActivityMessage(activity, t)}</span>
          <span className="text-[12px] text-muted-foreground">
            {formatRelativeTime(activity.createdAt, intlLocale)}
          </span>
        </div>
      </div>
    </div>
  )
}

export function ConversationTabTimelineActivity({
  activity
}: {
  activity: GitHubIssueTimelineItem
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return renderTimelineActivity(activity, t, intlLocale)
}
