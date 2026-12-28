import {
  CircleCheck,
  CircleX,
  GitMerge,
  GitPullRequest,
  LoaderCircle,
  type LucideIcon
} from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatPrCommentRelativeTime } from '#shared/source-control/review-comments/pr-comment-time'
import type { ActivityEvent } from './activity-events'

const NAME_SLOT = '\u0000'

const ICONS: Record<ActivityEvent['kind'], [LucideIcon, string]> = {
  merged: [GitMerge, 'text-purple-600 dark:text-purple-400'],
  failed: [CircleX, 'text-destructive'],
  running: [LoaderCircle, 'text-status-warning-text animate-spin motion-reduce:animate-none'],
  approved: [CircleCheck, 'text-status-success'],
  changesRequested: [CircleX, 'text-destructive'],
  opened: [GitPullRequest, 'text-muted-foreground/70']
}

function eventText({ kind, name, count = 0 }: ActivityEvent, t: Translate): string {
  switch (kind) {
    case 'merged':
      return name
        ? t('auto.components.PullRequestPage.statusMergedInto', 'Merged into {{base}}', {
            base: name
          })
        : t('auto.components.github.pr.merge.state.83ecdbb4a6', 'Merged')
    case 'failed':
      return name
        ? t(
            'auto.components.right.sidebar.checks.panel.content.pipelineFailed',
            '{{name}} failed',
            { name: NAME_SLOT }
          )
        : t('pullRequestSidebar.checksFailed', '{{count}} failed', { count })
    case 'running':
      return t('pullRequestSidebar.checksRunning', 'CI running {{count}} checks', {
        count,
        defaultValue_one: 'CI running {{count}} check'
      })
    case 'approved':
      return t('pullRequestSidebar.reviewerApproved', '{{login}} approved', { login: NAME_SLOT })
    case 'changesRequested':
      return t('pullRequestSidebar.reviewerAskedChanges', '{{login}} requested changes', {
        login: NAME_SLOT
      })
    case 'opened':
      return t('pullRequestSidebar.openedBy', 'Opened by {{login}}', { login: NAME_SLOT })
  }
}

/** One line of the feed that is not a comment, such as "2 failed" or "Opened by …". */
export function ActivityEventRow({
  event,
  now
}: {
  event: ActivityEvent
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const [Icon, tone] = ICONS[event.kind]
  const [before, after] = eventText(event, t).split(NAME_SLOT)
  return (
    <div className="flex min-w-0 items-start gap-2 text-[13px] leading-5 text-muted-foreground">
      <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
        <Icon className={cn('size-4', tone)} />
      </span>
      <span className="min-w-0 wrap-anywhere">
        {before}
        {after === undefined ? null : (
          <>
            <span className="font-medium text-foreground">{event.name}</span>
            {after}
          </>
        )}
        {event.at ? (
          <span className="ml-2 text-xs whitespace-nowrap tabular-nums">
            {formatPrCommentRelativeTime(event.at, now, t)}
          </span>
        ) : null}
      </span>
    </div>
  )
}
