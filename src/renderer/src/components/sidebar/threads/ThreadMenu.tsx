import type { ReactNode } from 'react'
import { Bell, BellOff, Check, RotateCcw, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'

export function ThreadMenu({
  disabled,
  children,
  done,
  action,
  unread,
  onToggleRead,
  onToggle,
  onDelete
}: {
  disabled?: boolean
  children: ReactNode
  done: boolean
  action: string
  unread?: boolean
  onToggleRead?: () => void
  onToggle?: () => void
  onDelete: () => void
}) {
  const t = useTranslate()
  const Icon = done ? RotateCcw : Check
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div>{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {onToggleRead && (
          <ContextMenuItem onSelect={onToggleRead}>
            {unread ? <BellOff /> : <Bell />}
            {unread
              ? t('threads.markRead', 'Mark as read')
              : t('threads.markUnread', 'Mark as unread')}
          </ContextMenuItem>
        )}
        {onToggle && (
          <ContextMenuItem onSelect={onToggle}>
            <Icon />
            {action}
          </ContextMenuItem>
        )}
        {(onToggleRead || onToggle) && <ContextMenuSeparator />}
        <ContextMenuItem disabled={disabled} variant="destructive" onSelect={onDelete}>
          <Trash2 />
          {t('threads.delete', 'Delete thread')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
