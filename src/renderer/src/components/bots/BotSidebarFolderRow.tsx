import React from 'react'
import {
  ChevronRight,
  Ellipsis,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  Pencil,
  Users
} from 'lucide-react'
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
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'
import { botSidebarFolderRowId } from '../../../../shared/bots/bot-sidebar-folder-rows'
import { AttentionDot } from './AttentionDot'
import { BotAvatar } from './BotAvatar'
import type { BotFolderDialogState } from './BotFolderDialogs'
import type { BotSidebarFolderSummary } from './bot-sidebar-folder-summary'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'

/** One folder in the Bots tree: its fold, its name, and the menu that edits only this folder. */
export function BotSidebarFolderRow({
  folder,
  depth,
  expanded,
  hasChildren,
  summary,
  onToggle,
  onAction,
  drag,
  dropTarget = false
}: {
  folder: BotSidebarFolder
  depth: number
  expanded: boolean
  hasChildren: boolean
  summary?: BotSidebarFolderSummary
  onToggle: () => void
  onAction: (action: BotFolderDialogState) => void
  drag?: BotSidebarEntryDrag
  dropTarget?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.folders.actions', 'Folder actions for {{name}}', { name: folder.name })
  const FolderIcon = expanded && hasChildren ? FolderOpen : Folder
  const canDrag = drag?.onPointerDown !== undefined
  const memberCountLabel = summary
    ? t('bots.folders.memberCount', 'Bots: {{members}}', {
        members: summary.memberCount
      })
    : null
  const rowLabel = summary
    ? [
        folder.name,
        memberCountLabel,
        summary.attentionCount > 0
          ? t('bots.folders.attentionCount', '{{count}} need you', {
              count: summary.attentionCount
            })
          : null,
        summary.workingCount > 0
          ? t('bots.folders.workingCount', '{{count}} working', {
              count: summary.workingCount
            })
          : null,
        summary.unreadCount > 0
          ? t('bots.folders.unreadCount', '{{count}} unread', {
              count: summary.unreadCount
            })
          : null
      ]
        .filter(Boolean)
        .join(', ')
    : folder.name
  return (
    <BotSidebarDragFrame id={botSidebarFolderRowId(folder.id)} drag={drag}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className="min-w-0"
            style={{ paddingInlineStart: `min(${depth * 12}px, 40%)` }}
            data-bot-folder-drop-target={folder.id}
          >
            <div
              className={cn(
                'ml-1 flex min-w-0 items-center rounded-md pr-1 hover:bg-sidebar-accent',
                dropTarget && 'bg-sidebar-accent ring-1 ring-sidebar-ring ring-inset'
              )}
            >
              <button
                type="button"
                aria-disabled={!hasChildren || undefined}
                aria-expanded={hasChildren ? expanded : undefined}
                aria-label={rowLabel}
                tabIndex={hasChildren ? undefined : -1}
                data-bot-folder-row={folder.id}
                data-project-group-header-drag-handle={canDrag ? '' : undefined}
                className={cn(
                  'flex min-h-7 min-w-0 flex-1 items-center gap-1 rounded-md pl-1.25 text-start text-[13px] leading-5 outline-none select-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset',
                  canDrag ? 'cursor-grab active:cursor-grabbing' : hasChildren && 'cursor-pointer'
                )}
                onClick={hasChildren ? onToggle : undefined}
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  {hasChildren ? (
                    <ChevronRight
                      className={cn(
                        'size-3.5 motion-safe:transition-transform',
                        expanded && 'rotate-90'
                      )}
                    />
                  ) : null}
                </span>
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <TruncatedSidebarLabel text={folder.name} className="min-w-0 flex-1" />
                {summary && summary.memberCount > 0 ? (
                  <FolderSummary
                    summary={summary}
                    expanded={expanded}
                    memberCountLabel={memberCountLabel}
                  />
                ) : null}
              </button>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    className="shrink-0"
                    aria-label={label}
                    data-repo-header-action=""
                  >
                    <Ellipsis className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" side="bottom" sideOffset={6} className="w-48">
                  <FolderMenuItems folderId={folder.id} onAction={onAction} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <FolderMenuItems folderId={folder.id} onAction={onAction} contextMenu />
        </ContextMenuContent>
      </ContextMenu>
    </BotSidebarDragFrame>
  )
}

function FolderMenuItems({
  folderId,
  onAction,
  contextMenu = false
}: {
  folderId: string
  onAction: (action: BotFolderDialogState) => void
  contextMenu?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const Item = contextMenu ? ContextMenuItem : DropdownMenuItem
  const Separator = contextMenu ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      <Item onSelect={() => onAction({ type: 'rename', folderId })}>
        <Pencil className="size-3.5" />
        {t('bots.folders.renameTitle', 'Rename folder')}
      </Item>
      <Item onSelect={() => onAction({ type: 'create', parentId: folderId })}>
        <FolderPlus className="size-3.5" />
        {t('bots.folders.createChildTitle', 'New subfolder')}
      </Item>
      <Item onSelect={() => onAction({ type: 'addBots', folderId })}>
        <Users className="size-3.5" />
        {t('bots.folders.addBots', 'Move bots here…')}
      </Item>
      <Item onSelect={() => onAction({ type: 'move', folderId })}>
        <FolderInput className="size-3.5" />
        {t('bots.folders.move', 'Move folder…')}
      </Item>
      <Separator />
      <Item onSelect={() => onAction({ type: 'remove', folderId })}>
        <FolderMinus className="size-3.5" />
        {t('bots.folders.remove', 'Remove folder…')}
      </Item>
    </>
  )
}

function FolderSummary({
  summary,
  expanded,
  memberCountLabel
}: {
  summary: BotSidebarFolderSummary
  expanded: boolean
  memberCountLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span
        className="text-2xs text-muted-foreground tabular-nums"
        title={memberCountLabel ?? undefined}
      >
        {summary.memberCount}
      </span>
      {!expanded ? (
        <>
          <span className="flex shrink-0 items-center -space-x-1.5" aria-hidden="true">
            {summary.bots.slice(0, 3).map((bot) => (
              <BotAvatar
                key={`${bot.hostId}/${bot.id}`}
                bot={bot}
                className="size-4 rounded-full ring-1 ring-sidebar text-3xs"
              />
            ))}
          </span>
          {summary.attentionCount > 0 ? (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-status-warning-background px-1.5 py-0.5 text-3xs font-medium text-status-warning-text tabular-nums"
              title={t('bots.folders.attentionCount', '{{count}} need you', {
                count: summary.attentionCount
              })}
            >
              <AttentionDot />
              {summary.attentionCount}
            </span>
          ) : null}
          {summary.workingCount > 0 ? (
            <span
              className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground tabular-nums"
              title={t('bots.folders.workingCount', '{{count}} working', {
                count: summary.workingCount
              })}
            >
              <StatusIndicator status="working" showTooltip={false} aria-hidden />
              <span>{summary.workingCount}</span>
            </span>
          ) : null}
          {summary.unreadCount > 0 && summary.attentionCount === 0 ? (
            <span
              className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground/75"
              title={t('bots.folders.unreadCount', '{{count}} unread', {
                count: summary.unreadCount
              })}
            />
          ) : null}
        </>
      ) : null}
    </span>
  )
}
