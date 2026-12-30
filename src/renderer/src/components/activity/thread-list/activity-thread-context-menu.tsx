import React from 'react'
import { Bell, BellOff, Copy, ExternalLink, PanelRight, X } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { getWorktreeRowLocalPathOpenOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import { useAppStore } from '@/store/index'
import { isClearableActivityThread } from './activity-clear-completed'
import { activityThreadRowCopy } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'

type CopyTarget = { key: string; label: string; value: string }

export function getActivityThreadCopyTargets(
  thread: AgentPaneThread,
  hasWorkspace: boolean,
  t: Translate = translate
): CopyTarget[] {
  const title: CopyTarget = {
    key: 'title',
    label: t('auto.components.activity.ActivityThreadContextMenu.copyTitle', 'Copy Title'),
    value: activityThreadRowCopy(thread, t).taskTitle
  }
  // Why gated: synthetic floating/standalone worktrees have no path.
  if (!hasWorkspace || !thread.worktree.path) {
    return [title]
  }
  const path: CopyTarget = {
    key: 'path',
    label: t('auto.components.activity.ActivityThreadContextMenu.copyPath', 'Copy Path'),
    value: thread.worktree.path
  }
  // Same order as the workspace menu: Copy Path, then the name.
  return [path, title]
}

function formatCopyTarget(thread: AgentPaneThread, target: CopyTarget): string {
  if (target.key !== 'path') {
    return target.value
  }
  const owner = getWorktreeRowLocalPathOpenOwner(
    useAppStore.getState(),
    thread.worktree,
    thread.repo?.connectionId
  )
  return formatClipboardFilePath(target.value, owner)
}

function copyActivityThreadTarget(thread: AgentPaneThread, target: CopyTarget): void {
  const text = formatCopyTarget(thread, target)
  if (target.key === 'path') {
    void copyPathText(text)
    return
  }
  void copyClipboardText({
    text,
    failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
  })
}

/** Right-click actions for an activity row; mirrors the row's own click and hover actions. */
export function ActivityThreadContextMenu({
  thread,
  canJump,
  canMarkUnread,
  getTargets,
  onOpen,
  onJump,
  onMarkRead,
  onMarkUnread,
  onMarkManyRead,
  onMarkManyUnread,
  onClear,
  onClearMany,
  children
}: {
  thread: AgentPaneThread
  canJump: boolean
  canMarkUnread: (thread: AgentPaneThread) => boolean
  /** Called as the menu opens; returns every agent the menu should act on. */
  getTargets?: (thread: AgentPaneThread) => readonly AgentPaneThread[]
  onOpen: (thread: AgentPaneThread) => void
  onJump: (thread: AgentPaneThread) => void
  onMarkRead: (thread: AgentPaneThread) => void
  onMarkUnread: (thread: AgentPaneThread) => void
  onMarkManyRead: (threads: readonly AgentPaneThread[]) => void
  onMarkManyUnread: (threads: readonly AgentPaneThread[]) => void
  onClear: (thread: AgentPaneThread) => void
  onClearMany: (threads: readonly AgentPaneThread[]) => void
  /** Receives whether the menu is open, so the row can keep its preview out of the way. */
  children: (menuOpen: boolean) => React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = React.useState(false)
  // Why a snapshot: the pointerdown on a portaled item clears the list selection before onSelect.
  const [targets, setTargets] = React.useState<readonly AgentPaneThread[]>([thread])

  React.useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen])

  const handleOpenChange = (open: boolean): void => {
    if (open) {
      window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
      setTargets(getTargets?.(thread) ?? [thread])
    }
    setMenuOpen(open)
  }

  return (
    <ContextMenu open={menuOpen} onOpenChange={handleOpenChange}>
      <ContextMenuTrigger asChild>{children(menuOpen)}</ContextMenuTrigger>
      {/* Why no focus restore: refocusing the row would reopen its hover preview and pin it open. */}
      <ContextMenuContent className="w-52" onCloseAutoFocus={(event) => event.preventDefault()}>
        <ContextMenuLabel>
          {t('auto.components.activity.ActivityThreadContextMenu.agentSection', 'Agent')}
        </ContextMenuLabel>
        {targets.length > 1 ? (
          <ActivityThreadBulkMenuItems
            targets={targets}
            canMarkUnread={canMarkUnread}
            onMarkManyRead={onMarkManyRead}
            onMarkManyUnread={onMarkManyUnread}
            onClearMany={onClearMany}
          />
        ) : (
          <ActivityThreadSingleMenuItems
            thread={thread}
            canJump={canJump}
            canMarkUnread={canMarkUnread(thread)}
            onOpen={onOpen}
            onJump={onJump}
            onMarkRead={onMarkRead}
            onMarkUnread={onMarkUnread}
            onClear={onClear}
          />
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function ActivityThreadSingleMenuItems({
  thread,
  canJump,
  canMarkUnread,
  onOpen,
  onJump,
  onMarkRead,
  onMarkUnread,
  onClear
}: {
  thread: AgentPaneThread
  canJump: boolean
  canMarkUnread: boolean
  onOpen: (thread: AgentPaneThread) => void
  onJump: (thread: AgentPaneThread) => void
  onMarkRead: (thread: AgentPaneThread) => void
  onMarkUnread: (thread: AgentPaneThread) => void
  onClear: (thread: AgentPaneThread) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ContextMenuItem onSelect={() => onOpen(thread)}>
        <PanelRight className="size-3.5" />
        {t('auto.components.activity.ActivityThreadContextMenu.open', 'Open')}
      </ContextMenuItem>
      {canJump ? (
        <ContextMenuItem onSelect={() => onJump(thread)}>
          <ExternalLink className="size-3.5" />
          {t('auto.components.activity.ActivityThreadContextMenu.goToWorkspace', 'Go to Workspace')}
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
      {getActivityThreadCopyTargets(thread, canJump, t).map((target) => (
        <ContextMenuItem key={target.key} onSelect={() => copyActivityThreadTarget(thread, target)}>
          <Copy className="size-3.5" />
          {target.label}
        </ContextMenuItem>
      ))}
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={!thread.unread && !canMarkUnread}
        onSelect={() => (thread.unread ? onMarkRead(thread) : onMarkUnread(thread))}
      >
        {thread.unread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
        {thread.unread
          ? t('auto.components.activity.ActivityThreadContextMenu.markRead', 'Mark Read')
          : t('auto.components.activity.ActivityThreadContextMenu.markUnread', 'Mark Unread')}
      </ContextMenuItem>
      {isClearableActivityThread(thread) ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => onClear(thread)}>
            <X className="size-3.5" />
            {t('auto.components.activity.ActivityThreadContextMenu.clear', 'Clear from List')}
          </ContextMenuItem>
        </>
      ) : null}
    </>
  )
}

// Single-agent actions (Open, Go to Workspace, Copy) are hidden, as in the workspace menu.
function ActivityThreadBulkMenuItems({
  targets,
  canMarkUnread,
  onMarkManyRead,
  onMarkManyUnread,
  onClearMany
}: {
  targets: readonly AgentPaneThread[]
  canMarkUnread: (thread: AgentPaneThread) => boolean
  onMarkManyRead: (threads: readonly AgentPaneThread[]) => void
  onMarkManyUnread: (threads: readonly AgentPaneThread[]) => void
  onClearMany: (threads: readonly AgentPaneThread[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const unread = targets.filter((target) => target.unread)
  const read = targets.filter((target) => !target.unread && canMarkUnread(target))
  const clearable = targets.filter(isClearableActivityThread)
  return (
    <>
      {/* Why read wins when mixed: matches the single toggle, which offers Mark Read on any unread agent. */}
      {unread.length > 0 ? (
        <ContextMenuItem onSelect={() => onMarkManyRead(unread)}>
          <BellOff className="size-3.5" />
          {t(
            'auto.components.activity.ActivityThreadContextMenu.markManyRead',
            'Mark {{count}} Agents Read',
            { count: unread.length, defaultValue_one: 'Mark {{count}} Agent Read' }
          )}
        </ContextMenuItem>
      ) : (
        <ContextMenuItem disabled={read.length === 0} onSelect={() => onMarkManyUnread(read)}>
          <Bell className="size-3.5" />
          {read.length > 0
            ? t(
                'auto.components.activity.ActivityThreadContextMenu.markManyUnread',
                'Mark {{count}} Agents Unread',
                { count: read.length, defaultValue_one: 'Mark {{count}} Agent Unread' }
              )
            : t('auto.components.activity.ActivityThreadContextMenu.markUnread', 'Mark Unread')}
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem disabled={clearable.length === 0} onSelect={() => onClearMany(clearable)}>
        <X className="size-3.5" />
        {clearable.length > 0
          ? t(
              'auto.components.activity.ActivityThreadContextMenu.clearMany',
              'Clear {{count}} Agents from List',
              { count: clearable.length, defaultValue_one: 'Clear {{count}} Agent from List' }
            )
          : t('auto.components.activity.ActivityThreadContextMenu.clear', 'Clear from List')}
      </ContextMenuItem>
    </>
  )
}
