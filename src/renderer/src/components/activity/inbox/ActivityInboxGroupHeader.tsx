// A group-by-bot section header in the inbox: the bot (or the no-bot remainder), its unread count, and a
// chevron that folds its rows away. A plain button, so it stays reachable and operable by keyboard.
import React, { useLayoutEffect } from 'react'
import { ChevronDown, ChevronRight, Inbox } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '@/components/bots/BotAvatar'
import type { ActivityInboxGroup } from './activity-inbox-grouping'

export function ActivityInboxGroupHeader({
  group,
  collapsed,
  onToggle,
  onPendingFocusMount
}: {
  group: ActivityInboxGroup
  collapsed: boolean
  onToggle: (groupKey: string) => void
  // Set only while this header is the toggled one awaiting focus.
  onPendingFocusMount?: () => void
}): React.JSX.Element {
  // A late mount is a child-only commit the list's own effect never sees, so the header reports it.
  useLayoutEffect(() => {
    onPendingFocusMount?.()
  }, [onPendingFocusMount])
  const t = useTranslate()
  const label = group.bot?.name ?? t('activityInbox.otherActivity', 'Other activity')
  return (
    <button
      type="button"
      data-group-key={group.key}
      aria-expanded={!collapsed}
      aria-label={
        group.unreadCount > 0
          ? t('activityInbox.groupLabelUnread', '{{label}}, {{count}} unread', {
              label,
              count: group.unreadCount
            })
          : label
      }
      onClick={() => onToggle(group.key)}
      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left select-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {collapsed ? (
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      )}
      {group.bot ? (
        <BotAvatar bot={group.bot} className="size-4 shrink-0 rounded-full" />
      ) : (
        <Inbox className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{label}</span>
      {group.unreadCount > 0 ? (
        <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
          {group.unreadCount}
          <span className="sr-only">
            {t('activityInbox.unreadCount', '{{count}} unread', { count: group.unreadCount })}
          </span>
        </span>
      ) : null}
    </button>
  )
}
