import { useState, type ReactNode, type TouchEvent } from 'react'
import {
  Bell,
  BellOff,
  Check,
  Clock,
  Pin,
  PinOff,
  Undo2,
  SquareArrowOutUpRight,
  Trash2
} from 'lucide-react'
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
import {
  getPinnedThreadKeys,
  isSidebarThreadPinned,
  toggleSidebarThreadPin
} from './pinned-threads'
import { useUnifiedThreads, type UnifiedThreadActions } from './unified-threads-store'
import { ThreadStartWslHostMenuItem } from './ThreadStartWslHostMenuItem'
import { readTerminalBell } from './read-terminal-bell'
import { captureThreadMenuTarget } from './thread-menu-target'

// The enclosing hover card tries to cancel touchstart, which React registers as passive.
const keepTouchFromHoverCard = (event: TouchEvent) => event.stopPropagation()

/** One menu for a thread wherever it is listed outside a workspace card's own agent rows. */
export function UnifiedThreadMenu({
  thread,
  actions,
  archived = false,
  doneDisabled,
  snooze,
  onOpenChange,
  openThreadItems,
  children
}: {
  thread: SidebarThread
  actions: UnifiedThreadActions
  archived?: boolean
  doneDisabled?: 'closing' | 'running'
  /** Absent where the view has no Snoozed section. */
  snooze?: 'snoozed' | 'available' | 'unavailable'
  onOpenChange?: (open: boolean) => void
  /** Items for a thread that is open in a tab; passed in to keep them out of the cards' startup code. */
  openThreadItems?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [target, setTarget] = useState<ReturnType<typeof captureThreadMenuTarget> | null>(null)
  const open = !!target
  const changeOpen = (next: boolean): void => {
    setTarget(next ? captureThreadMenuTarget(thread.paneKey) : null)
    onOpenChange?.(next)
  }
  const select = (action: () => void) => () => target?.run(action)
  // Only activity events and a terminal's bell carry read state. A snoozed thread shows none.
  const markable =
    !archived &&
    snooze !== 'snoozed' &&
    !thread.saved &&
    (thread.unread || thread.latestEvent !== null)
  return (
    <ContextMenu open={open} onOpenChange={changeOpen}>
      <ContextMenuTrigger
        asChild
        onTouchStart={keepTouchFromHoverCard}
        onTouchEnd={(event) => {
          // The tap synthesized after a long press would open the row and dismiss its menu.
          if (open && event.cancelable) {
            event.preventDefault()
          }
        }}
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
      <ContextMenuContent onTouchStart={keepTouchFromHoverCard}>
        <ThreadStartWslHostMenuItem thread={thread} />
        <ContextMenuItem onSelect={select(() => actions.open(thread))}>
          <SquareArrowOutUpRight />
          {thread.saved
            ? t('threads.reopenInNewTab', 'Open in a new tab')
            : t('components.sidebar.agentRowMenu.open', 'Open')}
        </ContextMenuItem>
        {thread.waitingWorkers?.map((worker) => (
          <ContextMenuItem key={worker.paneKey} onSelect={select(() => actions.open(worker))}>
            <SquareArrowOutUpRight />
            {t('sidebar.unified.openWorker', 'Open worker · {{name}}', {
              name: worker.paneTitle || worker.tab.title
            })}
          </ContextMenuItem>
        ))}
        {!archived && !thread.saved ? (
          <ContextMenuItem
            onSelect={select(() =>
              toggleSidebarThreadPin(thread, useUnifiedThreads.getState().records)
            )}
          >
            {isSidebarThreadPinned(
              thread,
              getPinnedThreadKeys(),
              useUnifiedThreads.getState().records
            ) ? (
              <PinOff />
            ) : (
              <Pin />
            )}
            {isSidebarThreadPinned(
              thread,
              getPinnedThreadKeys(),
              useUnifiedThreads.getState().records
            )
              ? t('threads.unpin', 'Unpin thread')
              : t('threads.pin', 'Pin thread')}
          </ContextMenuItem>
        ) : null}
        {markable ? (
          <ContextMenuItem
            onSelect={select(() =>
              thread.plainTerminal
                ? readTerminalBell(thread)
                : thread.unread
                  ? appStoreActions.acknowledgeAgents([thread.paneKey], undefined, 'explicit')
                  : appStoreActions.unacknowledgeAgents([thread.paneKey])
            )}
          >
            {thread.unread ? <BellOff /> : <Bell />}
            {thread.unread
              ? t('threads.markRead', 'Mark as read')
              : t('threads.markUnread', 'Mark as unread')}
          </ContextMenuItem>
        ) : null}
        {archived ? (
          <ContextMenuItem
            disabled={!!doneDisabled}
            onSelect={select(() => actions.restore(thread.paneKey))}
          >
            <Undo2 />
            {t('threads.markNotDone', 'Mark as not done')}
          </ContextMenuItem>
        ) : (
          <ContextMenuItem
            disabled={!!doneDisabled}
            onSelect={select(() => actions.archive(thread.paneKey))}
          >
            <Check />
            {t('threads.markDone', 'Mark as done')}
            {doneDisabled === 'running' ? (
              <span className="ml-auto pl-4 text-xs">{t('threads.running', 'Running')}</span>
            ) : null}
          </ContextMenuItem>
        )}
        {snooze === 'snoozed' ? (
          <ContextMenuItem onSelect={select(() => actions.wake(thread.paneKey))}>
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
                target={target}
                Item={ContextMenuItem}
                Separator={ContextMenuSeparator}
                title={shownThreadTitle(thread, t)}
                onSnooze={(until) => void actions.snooze(thread, until)}
              />
            </ContextMenuSubContent>
          </ContextMenuSub>
        ) : null}
        {openThreadItems}
        {!thread.plainTerminal ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={select(() => actions.remove(thread))}>
              <Trash2 />
              {t('threads.delete', 'Delete thread')}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}
