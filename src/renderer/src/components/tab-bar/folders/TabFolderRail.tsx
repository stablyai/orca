import React, { useCallback, useEffect, useRef, useState } from 'react'
import { FolderPlus, Pencil, Ungroup } from 'lucide-react'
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
import { useAppStore } from '@/store/index'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  clearTabFolderRenameRequest,
  isTabFolderRenameRequested,
  keepFocusForTabFolderRename,
  nextTabFolderName,
  requestTabFolderRename,
  sendTabFolderCommand
} from './tab-folder-commands'
import type { TabFolderRollup } from './tab-folder-status'
import { useTabFolderChipDrop } from './tab-folder-chip-drop'

export type TabFolderRailTab = {
  id: string
  title: () => string
  badge: TerminalTabAttentionBadge | null
}

export type TabFolderRailBucket = {
  key: string
  folder: TabFolder | null
  color: string | null
  active: boolean
  tabs: TabFolderRailTab[]
  /** One status for all of the chip's tabs, rolled up as a workspace card rolls up its panes. */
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

/** The pane's folders as one row of chips above the strip; the strip shows the active chip's tabs. */
export function TabFolderRail({
  worktreeId,
  groupId,
  buckets,
  onOpenBucket,
  onActivateTab
}: {
  worktreeId: string
  groupId: string
  buckets: readonly TabFolderRailBucket[]
  onOpenBucket: (key: string) => void
  onActivateTab: (tabId: string) => void
}): React.JSX.Element {
  return (
    <div
      data-tab-folder-rail=""
      className="scrollbar-none flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto"
    >
      {buckets.map((bucket) => (
        <TabFolderChip
          key={bucket.key}
          worktreeId={worktreeId}
          groupId={groupId}
          bucket={bucket}
          onOpen={() => onOpenBucket(bucket.key)}
          onActivateTab={onActivateTab}
        />
      ))}
    </div>
  )
}

const CHIP_CLASSES =
  '[-webkit-app-region:no-drag] flex h-6 max-w-64 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

function TabFolderChip({
  worktreeId,
  groupId,
  bucket,
  onOpen,
  onActivateTab
}: {
  worktreeId: string
  groupId: string
  bucket: TabFolderRailBucket
  onOpen: () => void
  onActivateTab: (tabId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { folder, tabs } = bucket
  const name = folder?.name ?? t('components.tab.bar.TabFolder.ungrouped', 'Other')
  const [editing, setEditing] = useState(() =>
    folder ? isTabFolderRenameRequested(folder.id) : false
  )
  const [draft, setDraft] = useState(name)
  const [menuOpen, setMenuOpen] = useState(false)
  const renameAfterMenuCloses = useRef(false)
  const focusFrame = useRef<number | null>(null)
  const folderId = folder?.id
  const { setNodeRef: setDropRef, drop } = useTabFolderChipDrop(
    { kind: 'tab-folder-chip', worktreeId, groupId, folderId: folderId ?? null },
    // A teammate's viewed workspace is theirs to group.
    !editing && isOwnWorkspaceKey(worktreeId)
  )
  useEffect(() => {
    if (folderId) {
      clearTabFolderRenameRequest(folderId)
    }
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
    if (folder && draft.trim() && draft.trim() !== folder.name) {
      sendTabFolderCommand(worktreeId, {
        type: 'updateTabFolder',
        groupId,
        folderId: folder.id,
        name: draft
      })
    }
  }
  const style: React.CSSProperties & Record<'--tab-folder-color', string> = {
    '--tab-folder-color': bucket.color ?? 'var(--muted-foreground)'
  }
  const stateClasses = bucket.active
    ? 'border-(--tab-folder-color) bg-accent text-foreground'
    : 'border-transparent text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground'
  // Chips a dragged tab can land on take the drop overlay's blue edge; the one under it, its fill too.
  const dropClasses =
    drop === 'over' ? 'relative' : drop === 'accepts' ? 'ring-1 ring-chart-2/50' : ''

  if (editing && folder) {
    return (
      <div
        data-tab-folder-chip={bucket.key}
        className={`${CHIP_CLASSES} ${stateClasses} w-44`}
        style={style}
      >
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

  const chip = (
    <button
      ref={setDropRef}
      type="button"
      data-tab-folder-chip={bucket.key}
      data-active={bucket.active ? 'true' : 'false'}
      data-tab-folder-drop={drop === 'none' ? undefined : drop}
      aria-pressed={bucket.active}
      className={`${CHIP_CLASSES} ${stateClasses} ${dropClasses}`}
      style={style}
      onClick={onOpen}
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
      <span className="size-2 shrink-0 rounded-full bg-(--tab-folder-color)" />
      <span className="min-w-0 truncate font-medium">{name}</span>
      {tabs.length > 1 ? (
        <span
          data-tab-folder-count=""
          className="shrink-0 text-3xs leading-4 font-medium text-muted-foreground tabular-nums"
        >
          {tabs.length}
        </span>
      ) : null}
      {bucket.rollup ? (
        <span data-tab-folder-rollup={bucket.rollup.status} className="inline-flex shrink-0">
          {overlayNewCardUnreadStatus(
            <StatusIndicator status={bucket.rollup.status} showTooltip={false} aria-hidden />,
            bucket.rollup.unread,
            'size-3'
          )}
        </span>
      ) : null}
    </button>
  )
  const withTabList = (trigger: React.JSX.Element): React.JSX.Element => (
    <HoverCard openDelay={150} closeDelay={80}>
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
  // A teammate's viewed workspace is theirs to group: its chips only open and list.
  if (!isOwnWorkspaceKey(worktreeId)) {
    return withTabList(chip)
  }
  if (!folder) {
    // The ungrouped tabs are no folder to rename or color; their menu makes them one.
    const groupThese = (): void => {
      const group = useAppStore
        .getState()
        .groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
      if (!group || tabs.length === 0) {
        return
      }
      const id = createNonSecureContextUuid()
      requestTabFolderRename(id)
      sendTabFolderCommand(worktreeId, {
        type: 'setTabFolder',
        tabIds: tabs.map((tab) => tab.id),
        folder: { id, name: nextTabFolderName(group) }
      })
    }
    return (
      <ContextMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
        {withTabList(<ContextMenuTrigger asChild>{chip}</ContextMenuTrigger>)}
        <ContextMenuContent
          animation="none"
          className="whitespace-nowrap"
          onCloseAutoFocus={keepFocusForTabFolderRename}
        >
          <ContextMenuItem onSelect={groupThese}>
            <FolderPlus className="size-3.5 shrink-0" />
            {t('components.tab.bar.TabFolder.groupUngrouped', 'Group These Tabs')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }
  return (
    <ContextMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
      {/* Both triggers land on the chip's button, so the menu opens where it was pressed. */}
      {withTabList(<ContextMenuTrigger asChild>{chip}</ContextMenuTrigger>)}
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
      </ContextMenuContent>
    </ContextMenu>
  )
}
