import { Mail, MailOpen } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

/** Flags a terminal or chat tab to come back to, or clears its unread markers. */
export function TabUnreadMenuItem({
  worktreeId,
  tabId,
  sessionId,
  isUnread
}: {
  worktreeId: string
  tabId: string
  /** Set for a structured chat, whose agent markers sit under its conversation. */
  sessionId?: string
  isUnread: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = isUnread ? MailOpen : Mail
  return (
    <ContextMenuItem
      onSelect={() =>
        appStoreActions.setTabUnreadByUser({ worktreeId, tabId, sessionId }, !isUnread)
      }
    >
      <Icon className="size-3.5 shrink-0" />
      {isUnread
        ? t('components.tab.bar.TabUnreadMenuItem.markRead', 'Mark as Read')
        : t('components.tab.bar.TabUnreadMenuItem.markUnread', 'Mark as Unread')}
    </ContextMenuItem>
  )
}
