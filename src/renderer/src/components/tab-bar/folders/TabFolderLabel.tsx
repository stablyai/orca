import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { ChevronsLeftRight, ChevronsRightLeft, Pencil, Ungroup, X } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useTranslate } from '@/i18n/use-translate'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { overlayNewCardUnreadStatus } from '@/components/sidebar/workspace-card/surface/WorktreeCardStatusSlot'
import { TabRenameInput } from '../strip/TabRenameInput'
import type { TerminalTabAttentionBadge } from '../terminal-tabs/terminal-tab-activity-status'
import {
  TerminalTabAttentionBadgeGlyph,
  terminalTabAttentionBadgeLabel
} from '../terminal-tabs/TerminalTabAttentionBadgeGlyph'
import { TabColorPickerRow } from '../terminal-tabs/TabColorPickerRow'
import type { TabFolder } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import { getDropIndicatorClasses, type DropIndicator } from '../strip/drop-indicator'
import {
  clearTabFolderRenameRequest,
  isTabFolderRenameRequested,
  sendTabFolderCommand
} from './tab-folder-commands'
import type { TabFolderRollup } from './tab-folder-status'
import { useTabFolderChipDrop } from './tab-folder-chip-drop'
import type { TabFolderDragData } from './tab-folder-drag'

type TabFolderLabelTab = {
  id: string
  title: () => string
  badge: TerminalTabAttentionBadge | null
}

export type TabFolderLabelModel = {
  folder: TabFolder
  color: string
  /** The strip item the label sits before; null puts it after the last. */
  beforeItemId: string | null
  tabs: TabFolderLabelTab[]
  /** One status for a collapsed folder's tabs, rolled up as a workspace card rolls up its panes. */
  rollup: TabFolderRollup | null
}

/** A tab's badge as tab rows outside the strip draw it; a quiet tab keeps a hollow place. */
function TabBadge({ badge }: { badge: TerminalTabAttentionBadge | null }): React.JSX.Element {
  return (
    <span data-tab-folder-badge={badge ?? 'quiet'} className="inline-flex shrink-0">
      {badge ? (
        <TerminalTabAttentionBadgeGlyph badge={badge} />
      ) : (
        <AgentStateDot state="idle" size="sm" title={null} className="opacity-60" />
      )}
    </span>
  )
}

const LABEL_CLASSES =
  'relative flex h-pill max-w-48 shrink-0 items-center gap-1.5 rounded-md border border-(--tab-folder-color) px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

/** Its own component, so titles are read only while the menu is open. */
function FolderTabMenuItems({
  tabs,
  onActivate
}: {
  tabs: readonly TabFolderLabelTab[]
  onActivate: (tabId: string) => void
}): React.JSX.Element {
  return (
    <>
      {tabs.map((tab) => (
        <ContextMenuItem key={tab.id} onSelect={() => onActivate(tab.id)}>
          <TabBadge badge={tab.badge} />
          <span className="max-w-72 min-w-0 truncate">{tab.title()}</span>
        </ContextMenuItem>
      ))}
    </>
  )
}

/** The label's menu, opened from the keyboard or a click, under the label. */
function openMenuBelow(label: HTMLElement): void {
  const { left, bottom } = label.getBoundingClientRect()
  label.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: left,
      clientY: bottom
    })
  )
}

/** A folder's name in the strip, before its tabs: press to collapse or expand, drag to move them all. */
export function TabFolderLabel({
  worktreeId,
  groupId,
  model,
  dropIndicator,
  onActivateTab,
  onClose
}: {
  worktreeId: string
  groupId: string
  model: TabFolderLabelModel
  dropIndicator: DropIndicator
  onActivateTab: (tabId: string) => void
  onClose?: (folderId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { folder, tabs } = model
  const { name } = folder
  const collapsed = folder.collapsed === true
  const isOwn = isOwnWorkspaceKey(worktreeId)
  const [editing, setEditing] = useState(() => isTabFolderRenameRequested(folder.id))
  const [draft, setDraft] = useState(name)
  const [menuOpen, setMenuOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const renameAfterMenuCloses = useRef(false)
  const focusFrame = useRef<number | null>(null)
  const folderId = folder.id
  // A teammate's viewed workspace is theirs to group.
  const editable = isOwn && !editing
  const { setNodeRef: setDropRef, drop } = useTabFolderChipDrop(
    { kind: 'tab-folder-chip', worktreeId, groupId, folderId },
    editable
  )
  const dragData: TabFolderDragData = { kind: 'tab-folder', worktreeId, groupId, folderId }
  const {
    setNodeRef: setDragRef,
    listeners,
    transform,
    isDragging
  } = useDraggable({ id: `tab-folder-label:${folderId}`, data: dragData, disabled: !editable })
  const setLabelRef = useCallback(
    (node: HTMLButtonElement | null) => {
      setDropRef(node)
      setDragRef(node)
    },
    [setDropRef, setDragRef]
  )
  useEffect(() => {
    clearTabFolderRenameRequest(folderId)
  }, [folderId])
  // Why: webview clicks miss the pointerdown Radix uses for outside-click, so dismiss on blur too.
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const dismiss = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [menuOpen])
  // Select the name so typing replaces it, as a tab rename does; keyed to the input's mount only.
  const setRenameInput = useCallback((input: HTMLInputElement | null) => {
    if (focusFrame.current !== null) {
      cancelAnimationFrame(focusFrame.current)
      focusFrame.current = null
    }
    if (input) {
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = null
        input.focus()
        input.select()
      })
    }
  }, [])
  const commitRename = (): void => {
    setEditing(false)
    if (draft.trim() && draft.trim() !== folder.name) {
      sendTabFolderCommand(worktreeId, {
        type: 'updateTabFolder',
        groupId,
        folderId: folder.id,
        name: draft
      })
    }
  }
  const setCollapsed = (next: boolean): void =>
    sendTabFolderCommand(worktreeId, {
      type: 'updateTabFolder',
      groupId,
      folderId,
      collapsed: next
    })
  const style: React.CSSProperties & Record<'--tab-folder-color', string> = {
    '--tab-folder-color': model.color,
    // Solid while it is dragged over other tabs' titles.
    backgroundColor: `color-mix(in srgb, var(--tab-folder-color) 24%, ${isDragging ? 'var(--background)' : 'transparent'})`,
    ...(isDragging && transform ? { transform: `translateX(${transform.x}px)`, zIndex: 12 } : {})
  }
  // A label a dragged tab can land on takes the drop overlay's blue edge; the one under it, its fill too.
  const dropClasses = drop === 'accepts' ? 'ring-1 ring-chart-2/50' : ''

  if (editing) {
    return (
      <div data-tab-folder-label={folderId} className={`${LABEL_CLASSES} w-44`} style={style}>
        <TabRenameInput
          ref={setRenameInput}
          value={draft}
          aria-label={t('components.tab.bar.TabFolder.renameInput', 'Group name')}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commitRename()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              setEditing(false)
            }
          }}
          onPointerDown={(event) => event.stopPropagation()}
        />
      </div>
    )
  }

  const label = (
    <button
      ref={setLabelRef}
      type="button"
      data-tab-folder-label={folderId}
      data-tab-folder-drop={drop === 'none' ? undefined : drop}
      aria-expanded={!collapsed}
      className={`${LABEL_CLASSES} ${dropClasses} ${getDropIndicatorClasses(dropIndicator)}`}
      style={style}
      {...listeners}
      // A teammate's folder is theirs to fold; its label opens the list of its tabs instead.
      onClick={(event) => (isOwn ? setCollapsed(!collapsed) : openMenuBelow(event.currentTarget))}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' && (isOwn || collapsed)) {
          event.preventDefault()
          openMenuBelow(event.currentTarget)
        }
      }}
      // Radix opens the menu at the pointer; other open menus close first.
      onContextMenu={() => window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))}
    >
      {drop === 'over' ? (
        <span
          aria-hidden
          className="tab-drop-overlay inset-0"
          style={{ borderRadius: 'inherit' }}
        />
      ) : null}
      <span className="min-w-0 truncate font-medium">{name}</span>
      {collapsed ? (
        <span
          data-tab-folder-count=""
          className="shrink-0 text-3xs leading-4 font-medium tabular-nums"
        >
          {tabs.length}
        </span>
      ) : null}
      {model.rollup ? (
        <span data-tab-folder-rollup={model.rollup.status} className="inline-flex shrink-0">
          {overlayNewCardUnreadStatus(
            <StatusIndicator status={model.rollup.status} showTooltip={false} aria-hidden />,
            model.rollup.unread,
            'size-3'
          )}
        </span>
      ) : null}
    </button>
  )
  // An expanded folder's tabs are in the strip already; the card stays mounted so the label does too.
  const withTabList = (trigger: React.JSX.Element): React.JSX.Element => (
    <HoverCard
      openDelay={300}
      closeDelay={80}
      open={listOpen && collapsed && !isDragging && !menuOpen}
      onOpenChange={setListOpen}
    >
      <HoverCardTrigger asChild>{trigger}</HoverCardTrigger>
      <HoverCardContent
        align="start"
        variant="row-details"
        className="w-88 max-w-[calc(100vw-1rem)]"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-tab-folder-list-tab={tab.id}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
            onClick={() => onActivateTab(tab.id)}
          >
            <TabBadge badge={tab.badge} />
            <span className="min-w-0 flex-1 truncate">{tab.title()}</span>
            {tab.badge ? (
              <span className="shrink-0 text-3xs text-muted-foreground">
                {terminalTabAttentionBadgeLabel(tab.badge, t)}
              </span>
            ) : null}
          </button>
        ))}
      </HoverCardContent>
    </HoverCard>
  )
  return (
    <ContextMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
      {/* Both triggers land on the label's button, so the menu opens where it was pressed. */}
      {withTabList(<ContextMenuTrigger asChild>{label}</ContextMenuTrigger>)}
      <ContextMenuContent
        animation="none"
        className="min-w-[13rem] max-w-[calc(100vw-1rem)] whitespace-nowrap"
        onCloseAutoFocus={(event) => {
          // The menu returns focus as it closes, which would blur-commit a rename opened from it.
          if (renameAfterMenuCloses.current) {
            renameAfterMenuCloses.current = false
            event.preventDefault()
            setDraft(folder.name)
            setEditing(true)
          }
        }}
      >
        {/* The hover list is pointer-only; this one takes the keyboard. */}
        {collapsed || !isOwn ? <FolderTabMenuItems tabs={tabs} onActivate={onActivateTab} /> : null}
        {isOwn ? (
          <>
            {collapsed ? <ContextMenuSeparator /> : null}
            <ContextMenuItem onSelect={() => setCollapsed(!collapsed)}>
              {collapsed ? (
                <ChevronsLeftRight className="size-3.5 shrink-0" />
              ) : (
                <ChevronsRightLeft className="size-3.5 shrink-0" />
              )}
              {collapsed
                ? t('components.tab.bar.TabFolder.expand', 'Expand Group')
                : t('components.tab.bar.TabFolder.collapse', 'Collapse Group')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() => {
                renameAfterMenuCloses.current = true
              }}
            >
              <Pencil className="size-3.5 shrink-0" />
              {t('components.tab.bar.TabFolder.rename', 'Rename Group')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                sendTabFolderCommand(worktreeId, {
                  type: 'setTabFolder',
                  tabIds: folder.tabIds,
                  folder: null
                })
              }
            >
              <Ungroup className="size-3.5 shrink-0" />
              {t('components.tab.bar.TabFolder.ungroup', 'Ungroup')}
            </ContextMenuItem>
            {onClose ? (
              <ContextMenuItem onSelect={() => onClose(folderId)}>
                <X className="size-3.5 shrink-0" />
                {t('components.tab.bar.TabFolder.close', 'Close Group')}
              </ContextMenuItem>
            ) : null}
            <ContextMenuSeparator />
            <TabColorPickerRow
              title={t('components.tab.bar.TabFolder.color', 'Group Color')}
              selectedColor={folder.color ?? null}
              onSelectColor={(color) =>
                sendTabFolderCommand(worktreeId, {
                  type: 'updateTabFolder',
                  groupId,
                  folderId: folder.id,
                  color
                })
              }
            />
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}
