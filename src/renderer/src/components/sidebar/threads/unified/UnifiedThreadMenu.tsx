import { useState, type ReactNode } from 'react'
import { Bell, BellOff, Check, Undo2, SquareArrowOutUpRight, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { SidebarThread } from '../thread-record'
import type { UnifiedThreadActions } from './unified-threads-store'

/** One menu for a thread wherever it is listed outside a workspace card's own agent rows. */
export function UnifiedThreadMenu({
  thread,
  actions,
  archived = false,
  archivable = true,
  removable = true,
  onOpenChange,
  openThreadItems,
  children
}: {
  thread: SidebarThread
  actions: UnifiedThreadActions
  archived?: boolean
  archivable?: boolean
  removable?: boolean
  onOpenChange?: (open: boolean) => void
  /** Items for a thread that is open in a tab; passed in to keep them out of the cards' startup code. */
  openThreadItems?: (close: () => void) => ReactNode
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const changeOpen = (next: boolean): void => {
    setOpen(next)
    onOpenChange?.(next)
  }
  // Only a turn that ended or asks something can be unread.
  const markable = !archived && !thread.saved && (thread.unread || thread.latestEvent !== null)
  return (
    <ContextMenu open={open} onOpenChange={changeOpen}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => actions.open(thread)}>
          <SquareArrowOutUpRight />
          {thread.saved
            ? t('threads.reopenInNewTab', 'Open in a new tab')
            : t('components.sidebar.agentRowMenu.open', 'Open')}
        </ContextMenuItem>
        {markable ? (
          <ContextMenuItem
            onSelect={() =>
              thread.unread
                ? appStoreActions.acknowledgeAgents([thread.paneKey], undefined, 'explicit')
                : appStoreActions.unacknowledgeAgents([thread.paneKey])
            }
          >
            {thread.unread ? <BellOff /> : <Bell />}
            {thread.unread
              ? t('threads.markRead', 'Mark as read')
              : t('threads.markUnread', 'Mark as unread')}
          </ContextMenuItem>
        ) : null}
        {archived ? (
          <ContextMenuItem onSelect={() => actions.restore(thread.paneKey)}>
            <Undo2 />
            {t('threads.markNotDone', 'Mark as not done')}
          </ContextMenuItem>
        ) : (
          <ContextMenuItem disabled={!archivable} onSelect={() => actions.archive(thread.paneKey)}>
            <Check />
            {t('threads.markDone', 'Mark as done')}
          </ContextMenuItem>
        )}
        {openThreadItems?.(() => changeOpen(false))}
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={!removable}
          onSelect={() => actions.remove(thread)}
        >
          <Trash2 />
          {t('threads.delete', 'Delete thread')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
