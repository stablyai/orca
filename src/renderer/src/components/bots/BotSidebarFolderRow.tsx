import React from 'react'
import { Ellipsis, Folder, FolderOpen, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ProjectHeaderActions } from '@/components/sidebar/worktree-list/rows/ProjectHeaderActions'
import { SectionHeaderCollapseAffordance } from '@/components/sidebar/worktree-list/rows/SectionHeaderCollapseAffordance'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle,
  stopRepoHeaderMenuEvent
} from '@/components/sidebar/worktree-list/rows/header-event-guards'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'
import type { summarizeBotPreview } from '../../../../shared/bots/bot-collapsed-preview'
import { AttentionDot } from './AttentionDot'
import { openBotSidebarFolderDialog } from './bot-sidebar-folder-store'

/** A folder's header, drawn as a project group's; folded, it still shows a bot that needs you or is unread. */
export function BotSidebarFolderRow({
  folder,
  collapsed,
  summary,
  draggable,
  dragging,
  dropTarget,
  onToggle
}: {
  folder: BotSidebarFolder
  collapsed: boolean
  summary: ReturnType<typeof summarizeBotPreview>
  /** Its drag frame reorders it; this draws the grab handle and the in-place drag. */
  draggable: boolean
  dragging: boolean
  /** A dragged bot would land in this folder. */
  dropTarget: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const rename = (): void => openBotSidebarFolderDialog({ kind: 'rename', folderId: folder.id })
  const remove = (): void => openBotSidebarFolderDialog({ kind: 'delete', folderId: folder.id })
  const FolderIcon = collapsed ? Folder : FolderOpen
  // Only the parts that hold anything, so a quiet folder reads as its name and size.
  const label = [
    t('bots.folders.headerLabel', '{{name}}, {{count}} bots', {
      name: folder.name,
      count: summary.total,
      defaultValue_one: '{{name}}, {{count}} bot'
    }),
    summary.attention > 0
      ? t('bots.folders.headerAttention', '{{n}} need you', { n: summary.attention })
      : null,
    summary.unread > 0
      ? t('bots.folders.headerUnread', '{{n}} unread', { n: summary.unread })
      : null
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-bot-folder-drop={folder.id}
          className={cn(
            'group relative mt-1 flex h-7 w-full items-center select-none gap-1.5 rounded-md pr-2 text-left',
            dragging && 'bg-accent/80 ring-1 ring-ring/40 shadow-md',
            dropTarget && 'bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40'
          )}
        >
          {/* The fold toggle; the actions sit beside it, not inside. A div, as a <button> can't arm the header drag. */}
          <div
            role="button"
            tabIndex={0}
            aria-expanded={!collapsed}
            aria-label={label}
            data-project-group-header-drag-handle={draggable ? '' : undefined}
            className={cn(
              'flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 self-stretch rounded-md pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset',
              draggable && 'cursor-grab active:cursor-grabbing'
            )}
            onClick={onToggle}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onToggle()
              }
            }}
          >
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              <FolderIcon className="size-3.5" />
            </span>
            <span className="min-w-0 truncate text-[13px] leading-4 font-semibold">
              {folder.name}
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              {summary.total}
            </span>
            {/* Folded, a waiting bot must not hide: Needs you wins over unread, as on the bot rows. */}
            {/* 1px down: by eye, the middle of a mostly lowercase name sits below the line box's. */}
            {collapsed && summary.attention > 0 ? (
              <AttentionDot className="translate-y-px" />
            ) : collapsed && summary.unread > 0 ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 translate-y-px rounded-full bg-sidebar-foreground/75"
              />
            ) : null}
          </div>
          <ProjectHeaderActions>
            <SectionHeaderCollapseAffordance collapsed={collapsed} onToggle={onToggle} />
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  data-repo-header-action=""
                  aria-label={t('bots.folders.actions', 'Folder actions for {{name}}', {
                    name: folder.name
                  })}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={stopRepoHeaderKeyboardToggle}
                  onPointerDown={handleRepoHeaderActionPointerDown}
                >
                  <Ellipsis className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                side="bottom"
                sideOffset={6}
                className="w-44"
                // Radix portals keep React bubbling through the header; block menu events from arming its drag or fold.
                onPointerDown={stopRepoHeaderMenuEvent}
                onMouseDown={stopRepoHeaderMenuEvent}
                onPointerUp={stopRepoHeaderMenuEvent}
                onMouseUp={stopRepoHeaderMenuEvent}
                onClick={stopRepoHeaderMenuEvent}
                onKeyDown={stopRepoHeaderMenuEvent}
              >
                <DropdownMenuItem onSelect={rename}>
                  <Pencil className="size-3.5" />
                  {t('bots.folders.rename', 'Rename folder…')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={remove}>
                  <Trash2 className="size-3.5" />
                  {t('bots.folders.delete', 'Delete folder…')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ProjectHeaderActions>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-44">
        <ContextMenuItem onSelect={rename}>
          <Pencil className="size-3.5" />
          {t('bots.folders.rename', 'Rename folder…')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={remove}>
          <Trash2 className="size-3.5" />
          {t('bots.folders.delete', 'Delete folder…')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
