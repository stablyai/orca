import { useState, type ReactNode } from 'react'
import { Bell, BellOff, Check, Clock, Undo2, SquareArrowOutUpRight, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { SnoozeMenuItems } from '../snooze/SnoozeMenuItems'
import type { SidebarThread } from '../thread-record'
import { shownThreadTitle } from './thread-list-title'
import type { UnifiedThreadActions } from './unified-threads-store'

/** One menu for a thread wherever it is listed outside a workspace card's own agent rows. */
export function UnifiedThreadMenu({
  thread,
  actions,
  archived = false,
  canChangeDone = true,
  removable = true,
  snooze,
  onOpenChange,
  openThreadItems,
  children
}: {
  thread: SidebarThread
  actions: UnifiedThreadActions
  archived?: boolean
  canChangeDone?: boolean
  removable?: boolean
  /** Absent where the view has no Snoozed section. */
  snooze?: 'snoozed' | 'available' | 'unavailable'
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
  // Only activity events carry read state, including a running turn.
  const markable = !archived && !thread.saved && (thread.unread || thread.latestEvent !== null)
  return (
    <ContextMenu open={open} onOpenChange={changeOpen}>
      <ContextMenuTrigger
        asChild
        onKeyDown={(event) => {
          if (
            event.key !== 'F10' ||
            !event.shiftKey ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          ) {
            return
          }
          event.preventDefault()
          if (event.repeat || open) {
            return
          }
          const { left, bottom } = event.currentTarget.getBoundingClientRect()
          event.currentTarget.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: left,
              clientY: bottom
            })
          )
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => actions.open(thread)}>
          <SquareArrowOutUpRight />
          {thread.saved
            ? t('threads.reopenInNewTab', 'Open in a new tab')
            : t('components.sidebar.agentRowMenu.open', 'Open')}
        </ContextMenuItem>
        {thread.waitingWorkers?.map((worker) => (
          <ContextMenuItem key={worker.paneKey} onSelect={() => actions.open(worker)}>
            <SquareArrowOutUpRight />
            {t('sidebar.unified.openWorker', 'Open worker · {{name}}', {
              name: worker.paneTitle || worker.tab.title
            })}
          </ContextMenuItem>
        ))}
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
          <ContextMenuItem
            disabled={!canChangeDone}
            onSelect={() => actions.restore(thread.paneKey)}
          >
            <Undo2 />
            {t('threads.markNotDone', 'Mark as not done')}
          </ContextMenuItem>
        ) : (
          <ContextMenuItem
            disabled={!canChangeDone}
            onSelect={() => actions.archive(thread.paneKey)}
          >
            <Check />
            {t('threads.markDone', 'Mark as done')}
          </ContextMenuItem>
        )}
        {snooze === 'snoozed' ? (
          <ContextMenuItem onSelect={() => actions.wake(thread.paneKey)}>
            <Clock />
            {t('threads.snooze.wake', 'Wake thread')}
          </ContextMenuItem>
        ) : snooze ? (
          <ContextMenuSub>
            <ContextMenuSubTrigger disabled={snooze === 'unavailable'}>
              <Clock />
              {t('threads.snooze.menu', 'Snooze')}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <SnoozeMenuItems
                paneKey={thread.paneKey}
                Item={ContextMenuItem}
                Separator={ContextMenuSeparator}
                title={shownThreadTitle(thread, t)}
                onSnooze={(until) => void actions.snooze(thread, until)}
              />
            </ContextMenuSubContent>
          </ContextMenuSub>
        ) : null}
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
