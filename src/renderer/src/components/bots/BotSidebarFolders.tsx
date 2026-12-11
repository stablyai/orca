import React, { useSyncExternalStore } from 'react'
import {
  Bot as BotIcon,
  Check,
  ChevronRight,
  FolderInput,
  FolderPlus,
  Pencil,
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
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import {
  BOT_SIDEBAR_UNGROUPED_FOLDER_ID,
  botSidebarFolderIdOf,
  createBotSidebarFolder,
  deleteBotSidebarFolder,
  hasCustomBotSidebarFolders,
  moveBotToSidebarFolder,
  renameBotSidebarFolder,
  setBotSidebarFolderCollapsed,
  type BotSidebarFolder
} from '../../../../shared/bots/bot-sidebar-folders'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { AttentionDot } from './AttentionDot'

/** A folder's header row in the Bots list, with what its members are doing. */
export type BotSidebarFolderRow = {
  kind: 'folder'
  id: string
  folder: BotSidebarFolder
  total: number
  working: number
  unread: number
  attention: number
}

// A folder just made opens its name for editing; the header reads the request when it mounts.
let pendingRenameFolderId: string | null = null
const renameListeners = new Set<() => void>()
function setPendingRename(folderId: string | null): void {
  pendingRenameFolderId = folderId
  renameListeners.forEach((listener) => listener())
}
// Requests come from menus, which hand focus back to where they opened from as they close; a name
// field opened before that would lose focus at once, which saves and closes it. So wait for the
// menu to leave the page, then for the focus hand-back it queues as it goes.
function requestFolderRename(folderId: string): void {
  let frames = 0
  const whenMenusClosed = (): void => {
    if (document.querySelector('[role="menu"]') && frames++ < 120) {
      requestAnimationFrame(whenMenusClosed)
      return
    }
    setTimeout(() => setPendingRename(folderId), 0)
  }
  whenMenusClosed()
}
function subscribeRename(listener: () => void): () => void {
  renameListeners.add(listener)
  return () => renameListeners.delete(listener)
}

/** Makes a folder named for editing, optionally moving one bot into it, and returns its id. */
export function createBotSidebarFolderNamed(name: string, firstKey?: string): string {
  const id = createNonSecureContextUuid()
  useAppStore.getState().updateBotSidebarFolders((current) => {
    const created = createBotSidebarFolder(current, id, name)
    return firstKey ? moveBotToSidebarFolder(created, firstKey, id) : created
  })
  requestFolderRename(id)
  return id
}

export function BotSidebarFolderHeader({
  row,
  draggable,
  onNewBotHere
}: {
  row: BotSidebarFolderRow
  draggable: boolean
  onNewBotHere: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const update = useAppStore((s) => s.updateBotSidebarFolders)
  const { folder } = row
  const ungrouped = folder.id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID
  const name = ungrouped ? t('bots.folders.ungrouped', 'Ungrouped') : folder.name
  const pendingRename = useSyncExternalStore(subscribeRename, () => pendingRenameFolderId)
  const beginRename = !ungrouped && pendingRename === folder.id
  const toggle = (): void =>
    update((current) => setBotSidebarFolderCollapsed(current, folder.id, !folder.collapsed))
  const label = t(
    'bots.folders.headerLabel',
    '{{name}}, {{working}} of {{total}} working, {{unread}} unread',
    { name, working: row.working, total: row.total, unread: row.unread }
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          aria-expanded={!folder.collapsed}
          aria-label={label}
          data-bot-sidebar-folder={folder.id}
          data-project-group-header-drag-handle={draggable ? '' : undefined}
          className="mt-1 flex h-7 min-w-0 cursor-pointer select-none items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent/60 focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) {
              return
            }
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggle()
            }
          }}
        >
          <ChevronRight
            aria-hidden
            className={cn('size-3 shrink-0 transition-transform', !folder.collapsed && 'rotate-90')}
          />
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <WorktreeTitleInlineRename
              displayName={name}
              className="text-xs font-medium text-foreground/80"
              editingClassName="flex-1"
              disabled={ungrouped}
              titleWrapper={(title) => title}
              onRename={(next) =>
                update((current) => renameBotSidebarFolder(current, folder.id, next))
              }
              beginEditing={beginRename}
              onBeginEditingConsumed={() => setPendingRename(null)}
            />
            {/* Folded, the header stands in for its members' marks. */}
            {folder.collapsed ? <FolderMarks row={row} /> : null}
          </div>
          <span className="shrink-0 tabular-nums text-2xs" aria-hidden>
            {row.working}/{row.total}
          </span>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {ungrouped ? null : (
          <ContextMenuItem onSelect={() => requestFolderRename(folder.id)}>
            <Pencil className="size-3.5" />
            {t('bots.folders.rename', 'Rename folder')}
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={onNewBotHere}>
          <BotIcon className="size-3.5" />
          {t('bots.folders.newBotHere', 'New bot in this folder')}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => createBotSidebarFolderNamed(t('bots.folders.defaultName', 'New folder'))}
        >
          <FolderPlus className="size-3.5" />
          {t('bots.folders.newFolder', 'New folder')}
        </ContextMenuItem>
        {ungrouped ? null : (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant="destructive"
              onSelect={() => update((current) => deleteBotSidebarFolder(current, folder.id))}
            >
              <Trash2 className="size-3.5" />
              {t('bots.folders.delete', 'Delete folder (keeps its bots)')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function FolderMarks({ row }: { row: BotSidebarFolderRow }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="flex shrink-0 items-center gap-1">
      {row.attention > 0 ? <AttentionDot /> : null}
      {row.unread > 0 ? (
        <span
          className="min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-medium tabular-nums text-primary-foreground"
          aria-label={t('bots.folders.unreadCount', '{{count}} unread', { count: row.unread })}
        >
          {row.unread > 99 ? '99+' : row.unread}
        </span>
      ) : null}
      {row.working > 0 ? (
        <StatusIndicator status="working" showTooltip={false} aria-hidden />
      ) : null}
    </span>
  )
}

/** A search result's folder, after its name; selecting the result opens that folder. */
export function BotSearchFolderTag({ entryKey }: { entryKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  const name = useAppStore((s) => {
    if (!hasCustomBotSidebarFolders(s.botSidebarFolders)) {
      return null
    }
    const folderId = botSidebarFolderIdOf(s.botSidebarFolders, entryKey)
    return folderId === BOT_SIDEBAR_UNGROUPED_FOLDER_ID
      ? ''
      : (s.botSidebarFolders.folders.find((folder) => folder.id === folderId)?.name ?? '')
  })
  if (name === null) {
    return null
  }
  return (
    <span className="ml-1.5 text-xs text-muted-foreground">
      {name || t('bots.folders.ungrouped', 'Ungrouped')}
    </span>
  )
}

/** "Move to folder ›" for a bot's or a group room's context menu; nothing while there are no folders. */
export function BotMoveToFolderMenu({ entryKey }: { entryKey: string }): React.JSX.Element | null {
  const t = useTranslate()
  const folders = useAppStore((s) => s.botSidebarFolders)
  const update = useAppStore((s) => s.updateBotSidebarFolders)
  if (!hasCustomBotSidebarFolders(folders)) {
    return (
      <ContextMenuItem
        onSelect={() =>
          createBotSidebarFolderNamed(t('bots.folders.defaultName', 'New folder'), entryKey)
        }
      >
        <FolderPlus className="size-3.5" />
        {t('bots.folders.moveToNew', 'Move to new folder')}
      </ContextMenuItem>
    )
  }
  const currentId = botSidebarFolderIdOf(folders, entryKey)
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <FolderInput className="size-3.5" />
        {t('bots.folders.moveTo', 'Move to folder')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-48">
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          {folders.folders.map((folder) => (
            <ContextMenuItem
              key={folder.id}
              disabled={folder.id === currentId}
              onSelect={() =>
                update((current) => moveBotToSidebarFolder(current, entryKey, folder.id))
              }
            >
              {folder.id === currentId ? (
                <Check className="size-3.5" />
              ) : (
                <span className="size-3.5" aria-hidden />
              )}
              <span className="truncate">
                {folder.id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID
                  ? t('bots.folders.ungrouped', 'Ungrouped')
                  : folder.name}
              </span>
            </ContextMenuItem>
          ))}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() =>
              createBotSidebarFolderNamed(t('bots.folders.defaultName', 'New folder'), entryKey)
            }
          >
            <FolderPlus className="size-3.5" />
            {t('bots.folders.newFolder', 'New folder')}
          </ContextMenuItem>
        </div>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
