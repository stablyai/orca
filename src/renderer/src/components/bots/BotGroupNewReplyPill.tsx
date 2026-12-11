import { ArrowDown, ArrowUp, CornerUpLeft, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import { BotAvatarTile } from './BotAvatar'
import { BOT_MASCOT_URLS } from './bot-mascots'

export type BotGroupNewReplyNotice = {
  nodeId: string
  direction: 'up' | 'down'
  authorName: string
  avatar?: string | null
  topicPreview: string
  count: number
  kind?: 'reply' | 'grouped'
}

/** Floating Plan A jump pill shown when an off-viewport thread receives a new async reply. */
export function BotGroupNewReplyPill({
  notice,
  onView,
  onDismiss,
  className
}: {
  notice: BotGroupNewReplyNotice | null
  onView: () => void
  onDismiss: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()

  if (!notice) {
    return <div role="status" aria-live="polite" className="sr-only" />
  }

  const parsedAvatar = parseBotAvatar(notice.avatar ?? null)
  const avatarSrc = parsedAvatar?.kind === 'mascot' ? BOT_MASCOT_URLS[parsedAvatar.id] : null
  const DirectionIcon = notice.direction === 'up' ? ArrowUp : ArrowDown
  const extraCount = notice.count > 1 ? notice.count - 1 : 0
  const messageText =
    notice.kind === 'grouped'
      ? notice.topicPreview
        ? t('bots.groups.thread.groupedIntoTopic', 'Grouped into "{{topic}}"', {
            topic: notice.topicPreview
          })
        : t('bots.groups.thread.groupedIntoTopicFallback', 'Grouped into an earlier topic')
      : notice.topicPreview
        ? t('bots.groups.thread.newReplyInTopic', '{{author}} replied in "{{topic}}"', {
            author: notice.authorName,
            topic: notice.topicPreview
          })
        : t('bots.groups.thread.newReply', '{{author}} replied', {
            author: notice.authorName
          })
  const viewLabel = t('bots.groups.thread.viewNewReply', 'View')
  const dismissLabel = t('bots.groups.thread.dismissNewReply', 'Dismiss')

  return (
    <div
      role="status"
      aria-live="polite"
      data-bot-group-new-reply-pill={notice.direction}
      data-bot-group-pill-kind={notice.kind ?? 'reply'}
      className={cn(
        'pointer-events-none absolute inset-x-0 z-20 flex justify-center px-3',
        notice.direction === 'up' ? 'top-3' : 'bottom-3',
        className
      )}
    >
      <div className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-chat-composer-border bg-popover/92 py-1 pr-1.5 pl-2.5 text-xs text-popover-foreground shadow-md backdrop-blur-md dark:border-white/15 dark:bg-secondary/95">
        <DirectionIcon aria-hidden className="size-3.5 shrink-0 text-chat-foreground-faint" />
        {notice.kind === 'grouped' ? (
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-chat-foreground"
          >
            <CornerUpLeft className="size-3" />
          </span>
        ) : (
          <BotAvatarTile
            src={avatarSrc}
            fallback={botFallback({ name: notice.authorName, avatar: notice.avatar ?? null })}
            className="size-5 shrink-0 rounded-md text-3xs"
          />
        )}
        <span className="min-w-0 truncate text-chat-foreground" title={messageText}>
          {messageText}
        </span>
        {extraCount > 0 ? (
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-chat-foreground-faint tabular-nums">
            +{extraCount}
          </span>
        ) : null}
        <button
          type="button"
          onClick={onView}
          className="min-h-6 shrink-0 rounded-full bg-foreground px-2.5 py-0.5 text-xs font-medium text-background transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {viewLabel}
        </button>
        <button
          type="button"
          aria-label={dismissLabel}
          title={dismissLabel}
          onClick={onDismiss}
          className="flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-full text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
