import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import { BotAvatar } from './BotAvatar'
import { useBotMessageCount, useBotTabUnread, type BotTabTarget } from './bot-message-counts'

export function BotTabAvatar({ bot, session }: { bot: Bot; session: string }) {
  return (
    <span className="relative inline-flex">
      <BotAvatar bot={bot} className="size-3 rounded-[3px] text-3xs" />
      <BotTabUnreadDot host={bot.hostId} session={session} />
    </span>
  )
}

export function BotTabUnreadDot(target: BotTabTarget) {
  return useBotTabUnread(target) ? (
    <span
      data-bot-unread-dot=""
      aria-hidden
      className="pointer-events-none absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-bot-unread ring-1 ring-background"
    />
  ) : null
}

export function unreadMessagesLabel(t: Translate, count: number): string {
  return t('bots.row.unreadMessages', '{{count}} unread messages', {
    count,
    defaultValue_one: '{{count}} unread message'
  })
}

export function BotMessageBadge({
  entryKey,
  compact = false
}: {
  entryKey: string
  compact?: boolean
}) {
  const count = useBotMessageCount(entryKey)
  const t = useTranslate()
  if (!count) {
    return null
  }
  return (
    <span
      data-bot-unread-count={count}
      role="img"
      aria-label={unreadMessagesLabel(t, count)}
      className={cn(
        'pointer-events-none absolute -top-1 -right-1 z-10 flex items-center justify-center rounded-full bg-bot-unread text-3xs leading-none font-semibold text-bot-unread-foreground tabular-nums ring-1 ring-sidebar',
        compact ? 'h-3.5 min-w-3.5 px-0.5 tracking-tight' : 'h-4 min-w-4 px-1'
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
