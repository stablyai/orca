import { ExternalLink, ListChecks, MessageSquare } from 'lucide-react'
import { ShortcutIcon } from '@/components/icons/ShortcutIcon'
import { Button } from '@/components/ui/button'
import { getReviewStateTone } from '@/components/github/review-state-presentation'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatShortcutStoryId } from '../../../../../../shared/shortcut/shortcut-story-reference'
import type { ShortcutStoryPreview } from '../../../../../../shared/shortcut/shortcut-story-preview'

const STATE_TONE = {
  unstarted: getReviewStateTone('draft'),
  started: getReviewStateTone('open'),
  done: getReviewStateTone('merged')
} as const

function Chip({ children }: { children: string }): React.JSX.Element {
  return (
    <span
      title={children}
      className="max-w-full truncate rounded-full border border-border px-1.5 text-3xs text-muted-foreground"
    >
      {children}
    </span>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-w-0 gap-2 text-xs">
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 text-foreground">{children}</span>
    </div>
  )
}

export function ShortcutStoryCard({ story }: { story: ShortcutStoryPreview }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const typeLabel = {
    feature: t('components.native-chat.shortcutPeek.typeFeature', 'Feature'),
    bug: t('components.native-chat.shortcutPeek.typeBug', 'Bug'),
    chore: t('components.native-chat.shortcutPeek.typeChore', 'Chore')
  }[story.storyType]
  const prStateLabel = {
    open: t('components.native-chat.shortcutPeek.prOpen', 'open'),
    merged: t('components.native-chat.shortcutPeek.prMerged', 'merged'),
    closed: t('components.native-chat.shortcutPeek.prClosed', 'closed')
  }
  const { comment } = { comment: story.lastComment }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
        <ShortcutIcon className="size-3.5 shrink-0" />
        <span className="shrink-0 font-mono">{formatShortcutStoryId(story.id)}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{typeLabel}</span>
        {story.blocked ? (
          <span className="shrink-0 rounded-full border border-destructive/30 bg-destructive/10 px-1.5 text-3xs font-medium text-destructive">
            {t('components.native-chat.shortcutPeek.blocked', 'Blocked')}
          </span>
        ) : null}
        {story.stateName ? (
          <span
            className={cn(
              'ml-auto inline-flex h-4.5 items-center rounded-full border px-1.5 text-2xs font-medium',
              STATE_TONE[story.stateCategory]
            )}
          >
            {story.archived
              ? t('components.native-chat.shortcutPeek.archived', '{{state}} (archived)', {
                  state: story.stateName
                })
              : story.stateName}
          </span>
        ) : null}
      </div>
      <div className="line-clamp-3 text-sm font-semibold text-foreground">{story.title}</div>
      <div className="flex flex-col gap-1">
        {story.owners.length > 0 ? (
          <Row label={t('components.native-chat.shortcutPeek.owners', 'Owners')}>
            {story.owners.join(', ')}
          </Row>
        ) : null}
        {story.epicName ? (
          <Row label={t('components.native-chat.shortcutPeek.epic', 'Epic')}>
            <span className="line-clamp-1">{story.epicName}</span>
          </Row>
        ) : null}
        {story.estimate !== null ? (
          <Row label={t('components.native-chat.shortcutPeek.estimate', 'Estimate')}>
            {story.estimate}
          </Row>
        ) : null}
        {story.tasks.total > 0 ? (
          <Row label={t('components.native-chat.shortcutPeek.tasks', 'Tasks')}>
            <span className="inline-flex items-center gap-1">
              <ListChecks className="size-3.5 text-muted-foreground" aria-hidden />
              {t('components.native-chat.shortcutPeek.tasksDone', '{{done}} of {{total}} done', {
                done: story.tasks.done,
                total: story.tasks.total
              })}
            </span>
          </Row>
        ) : null}
        {story.pullRequests.length > 0 ? (
          <Row label={t('components.native-chat.shortcutPeek.pullRequests', 'PRs')}>
            <span className="flex flex-col gap-0.5">
              {story.pullRequests.slice(0, 3).map((pr) => (
                <span key={pr.url} className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      'shrink-0 rounded-full border px-1.5 text-3xs',
                      getReviewStateTone(pr.state)
                    )}
                  >
                    {prStateLabel[pr.state]}
                  </span>
                  <span className="min-w-0 truncate" title={pr.title}>
                    #{pr.number} {pr.title}
                  </span>
                </span>
              ))}
            </span>
          </Row>
        ) : null}
      </div>
      {story.labels.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {story.labels.slice(0, 5).map((label) => (
            <Chip key={label}>{label}</Chip>
          ))}
        </div>
      ) : null}
      {comment ? (
        <div className="flex flex-col gap-0.5 rounded-md border border-border bg-muted/40 px-2 py-1.5">
          <div className="flex items-center gap-1 text-3xs text-muted-foreground">
            <MessageSquare className="size-3" aria-hidden />
            <span className="min-w-0 truncate">
              {comment.author ?? t('components.native-chat.shortcutPeek.comment', 'Comment')}
            </span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{formatRelativeTime(comment.createdAt, intlLocale)}</span>
          </div>
          <div className="line-clamp-3 text-xs whitespace-pre-line text-foreground">
            {comment.text}
          </div>
        </div>
      ) : null}
      <Button
        variant="link"
        size="inline"
        className="self-start"
        onClick={(event) => openAppHttpLink(story.url, { event })}
      >
        <ExternalLink className="size-3" aria-hidden />
        {t('components.native-chat.shortcutPeek.open', 'Open in Shortcut')}
      </Button>
    </div>
  )
}
