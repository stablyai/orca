import React from 'react'
import { CheckCircle2, CircleX, GitCommitHorizontal, GitPullRequest } from 'lucide-react'
import { Trans } from 'react-i18next'
import {
  getTimelineActivityVisual,
  renderCommitSha,
  renderTimelineActivityMessage
} from '@/components/github-item-dialog/discuss-item/conversation-tab-timeline'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { getReviewStateTone } from '@/components/github/review-state-presentation'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { i18n } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { PullRequestActivityItem } from './build-pull-request-activity'

type NonCommentActivityItem = Exclude<PullRequestActivityItem, { kind: 'comment_group' }>

function CompactTimelineRow({
  icon,
  iconClassName,
  timestamp,
  intlLocale,
  children
}: {
  icon: React.ReactNode
  iconClassName?: string
  timestamp: string
  intlLocale?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-[22px] min-w-0 items-center gap-2 pl-0.5 text-xs text-muted-foreground">
      <span
        className={cn(
          'inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground',
          iconClassName
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="contents">{children}</span>
          <span aria-hidden className="text-muted-foreground/60">
            ·
          </span>
          <span className="text-[11px] text-muted-foreground">
            {formatRelativeTime(timestamp, intlLocale)}
          </span>
        </div>
      </div>
    </div>
  )
}

export function PullRequestTabActivityEvent({
  item
}: {
  item: NonCommentActivityItem
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()

  if (item.kind === 'opened') {
    return (
      <CompactTimelineRow
        icon={<GitPullRequest className="size-3" />}
        iconClassName={cn(getReviewStateTone('open'), 'border-0 bg-secondary')}
        timestamp={item.timestamp}
        intlLocale={intlLocale}
      >
        <Trans
          i18n={i18n}
          defaults={t('pullRequestTab.activity.openedThis', '<actor/> opened this')}
          components={{
            actor: <span className="font-medium text-foreground">{item.author}</span>
          }}
        />
      </CompactTimelineRow>
    )
  }

  if (item.kind === 'event') {
    const { Icon, toneClass } = getTimelineActivityVisual(item.event)
    return (
      <CompactTimelineRow
        icon={<Icon className="size-3" />}
        iconClassName={toneClass ? cn(toneClass, 'border-0 bg-secondary') : undefined}
        timestamp={item.event.createdAt}
        intlLocale={intlLocale}
      >
        {renderTimelineActivityMessage(item.event, t)}
      </CompactTimelineRow>
    )
  }

  if (item.kind === 'commit_group') {
    const lastCommit = item.commits.at(-1)
    const count = item.commits.length
    const hasSha = Boolean(lastCommit?.commitSha)
    const template =
      count === 1
        ? hasSha
          ? t('pullRequestTab.activity.pushedOneCommitSha', '<actor/> pushed 1 commit <sha/>')
          : t('pullRequestTab.activity.pushedOneCommit', '<actor/> pushed 1 commit')
        : hasSha
          ? t(
              'pullRequestTab.activity.pushedManyCommitsSha',
              '<actor/> pushed {{commitCount}} commits through <sha/>',
              { commitCount: count }
            )
          : t(
              'pullRequestTab.activity.pushedManyCommits',
              '<actor/> pushed {{commitCount}} commits',
              { commitCount: count }
            )
    return (
      <CompactTimelineRow
        icon={<GitCommitHorizontal className="size-3" />}
        timestamp={item.timestamp}
        intlLocale={intlLocale}
      >
        <Trans
          i18n={i18n}
          defaults={template}
          components={{
            actor: <span className="font-medium text-foreground">{item.actor}</span>,
            sha: renderCommitSha(
              lastCommit?.commitSha,
              lastCommit?.commitMessage,
              lastCommit?.commitUrl
            )
          }}
        />
      </CompactTimelineRow>
    )
  }

  if (item.kind === 'check') {
    const checkUrl = item.check.url
    const checkLabel = checkUrl ? (
      <button
        type="button"
        onClick={(event) => openAppHttpLink(checkUrl, { event })}
        className="font-medium text-foreground hover:underline"
      >
        {item.check.name}
      </button>
    ) : (
      <span className="font-medium text-foreground">{item.check.name}</span>
    )
    return (
      <CompactTimelineRow
        icon={<CircleX className="size-3" />}
        iconClassName="text-destructive"
        timestamp={item.timestamp}
        intlLocale={intlLocale}
      >
        <Trans
          i18n={i18n}
          defaults={t('pullRequestTab.activity.checkFailed', '<check/> failed')}
          components={{ check: checkLabel }}
        />
      </CompactTimelineRow>
    )
  }

  return (
    <CompactTimelineRow
      icon={<CheckCircle2 className="size-3" />}
      iconClassName="text-status-success"
      timestamp={item.timestamp}
      intlLocale={intlLocale}
    >
      <span>{t('pullRequestTab.activity.allChecksPassed', 'All checks passed')}</span>
    </CompactTimelineRow>
  )
}
