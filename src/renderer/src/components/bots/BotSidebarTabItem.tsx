import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpDown, Pencil, SlidersHorizontal, Trash2 } from 'lucide-react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import {
  BOT_SIDEBAR_TAB_NAME_MAX_LENGTH,
  normalizeBotSidebarTabName,
  type BotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import type { BotSidebarTabMeta } from './use-bot-sidebar-tab-signals'

export const BOT_SIDEBAR_TAB_BUTTON_BASE =
  'relative inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs font-medium outline-none transition-[background-color,color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring'

function signalStatusText(signal: BotPreviewSignal, t: Translate): string | null {
  if (signal === 'attention') {
    return t('sidebar.cardSlot.needsYou', 'Needs you')
  }
  if (signal === 'unread') {
    return t('bots.chats.unread', 'Unread')
  }
  if (signal === 'working') {
    return t('sidebar.cardSlot.working', 'Working')
  }
  return null
}

function TabSignalMark({ signal }: { signal: BotPreviewSignal }): React.JSX.Element | null {
  if (signal === 'attention') {
    return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-warning" />
  }
  if (signal === 'unread') {
    return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-unread" />
  }
  if (signal === 'working') {
    return <AgentWorkingSpinner className="size-2.5 shrink-0" />
  }
  return null
}

function TabInlineRename({
  initialName,
  onCommit,
  onCancel
}: {
  initialName: string
  onCommit: (nextName: string, viaKeyboard: boolean) => void
  onCancel: (viaKeyboard: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(initialName)
  const inputRef = useRef<HTMLInputElement>(null)
  const doneRef = useRef(false)

  useEffect(() => {
    const el = inputRef.current
    if (!el) {
      return
    }
    el.focus()
    el.select()
  }, [])

  const finish = (save: boolean, viaKeyboard: boolean): void => {
    if (doneRef.current) {
      return
    }
    doneRef.current = true
    if (!save) {
      onCancel(viaKeyboard)
      return
    }
    const trimmed = normalizeBotSidebarTabName(draft)
    if (!trimmed || trimmed === initialName) {
      onCancel(viaKeyboard)
      return
    }
    onCommit(trimmed, viaKeyboard)
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={draft}
      maxLength={BOT_SIDEBAR_TAB_NAME_MAX_LENGTH}
      aria-label={t('bots.tabs.renameLabel', 'Rename tab')}
      className="h-6 w-24 shrink-0 rounded-md border border-ring bg-input/40 px-1.5 text-xs text-foreground outline-none"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(true, false)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          finish(true, true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          finish(false, true)
        }
      }}
    />
  )
}

/** One custom tab pill in the Bots sidebar tab strip, with inline rename and context menu. */
export function BotSidebarTabItem({
  id,
  panelId,
  tab,
  index,
  tabCount,
  isActive,
  isDropTarget,
  isDragging,
  renaming,
  meta,
  onStartRename,
  onCancelRename,
  onCommitRename,
  onSelect,
  onEdit,
  onMove,
  onManageTabs,
  onDelete,
  onPointerDown
}: {
  id: string
  panelId: string
  tab: BotSidebarTab
  index: number
  tabCount: number
  isActive: boolean
  isDropTarget: boolean
  isDragging: boolean
  renaming: boolean
  meta: BotSidebarTabMeta
  onStartRename: () => void
  onCancelRename: () => void
  onCommitRename: (name: string) => void
  onSelect: () => void
  onEdit: () => void
  onMove: (toIndex: number) => void
  onManageTabs: () => void
  onDelete: () => void
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const restoreFocusRef = useRef(false)
  const shownSignal = isActive ? null : meta.signal
  const statusText = shownSignal ? signalStatusText(shownSignal, t) : null
  const accessibleName = statusText
    ? `${tab.name} · ${meta.count} · ${statusText}`
    : `${tab.name} · ${meta.count}`

  useEffect(() => {
    if (!renaming && restoreFocusRef.current) {
      restoreFocusRef.current = false
      buttonRef.current?.focus()
    }
  }, [renaming])

  if (renaming) {
    return (
      <TabInlineRename
        initialName={tab.name}
        onCommit={(nextName, viaKeyboard) => {
          restoreFocusRef.current = viaKeyboard
          onCommitRename(nextName)
        }}
        onCancel={(viaKeyboard) => {
          restoreFocusRef.current = viaKeyboard
          onCancelRename()
        }}
      />
    )
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          ref={buttonRef}
          id={id}
          type="button"
          role="tab"
          aria-selected={isActive}
          aria-controls={panelId}
          aria-label={accessibleName}
          tabIndex={isActive ? 0 : -1}
          data-bot-sidebar-tab-id={tab.id}
          data-bot-sidebar-tab-drop-id={tab.id}
          data-drop-target={isDropTarget ? 'true' : undefined}
          className={cn(
            BOT_SIDEBAR_TAB_BUTTON_BASE,
            'max-w-32',
            isActive
              ? 'border-worktree-sidebar-border bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground shadow-xs'
              : 'border-transparent text-muted-foreground hover:bg-worktree-sidebar-accent/70 hover:text-worktree-sidebar-accent-foreground',
            isDropTarget &&
              'border-worktree-sidebar-ring bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground ring-1 ring-worktree-sidebar-ring',
            isDragging && 'opacity-35'
          )}
          onPointerDown={onPointerDown}
          onClick={onSelect}
          onDoubleClick={(event) => {
            event.stopPropagation()
            onStartRename()
          }}
        >
          <span className="min-w-0 truncate">{tab.name}</span>
          <span className="text-3xs text-muted-foreground tabular-nums">{meta.count}</span>
          {shownSignal ? <TabSignalMark signal={shownSignal} /> : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={onEdit}>
          <SlidersHorizontal className="size-3.5" />
          {t('bots.tabs.editMembers', 'Edit tab…')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onStartRename}>
          <Pencil className="size-3.5" />
          {t('bots.row.rename', 'Rename')}
        </ContextMenuItem>
        {tabCount > 1 ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={index === 0} onSelect={() => onMove(index - 1)}>
              <ArrowLeft className="size-3.5" />
              {t('bots.tabs.moveLeft', 'Move left')}
            </ContextMenuItem>
            <ContextMenuItem disabled={index === tabCount - 1} onSelect={() => onMove(index + 1)}>
              <ArrowRight className="size-3.5" />
              {t('bots.tabs.moveRight', 'Move right')}
            </ContextMenuItem>
          </>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onManageTabs}>
          <ArrowUpDown className="size-3.5" />
          {t('bots.tabs.manageMenu', 'Manage tabs…')}
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 className="size-3.5" />
          {t('bots.tabs.delete', 'Delete tab')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
