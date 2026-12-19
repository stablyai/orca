import { useContext, type PointerEventHandler } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Palette,
  Pencil,
  Plus,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  ContextMenuItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useFolderAttention, type FolderReview } from './bot-folder-attention'
import { saveFolders } from './bot-folder-storage'
import { reorderFolder, type FolderRow } from './bot-sidebar-folders'
import { FolderMenuContext, FolderGlyph } from './BotFolderMenu'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

function FolderActions({ row, context = false }: { row: FolderRow<Entry>; context?: boolean }) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  if (!menu) {
    return null
  }
  const { folder } = row
  const { layout, edit } = menu
  const index = layout.folders.indexOf(folder)
  const shift = (step: number) => {
    const target = layout.folders[index + step]
    if (target) {
      void saveFolders((l) => reorderFolder(l, folder.id, target.id))
    }
  }
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      <Item onSelect={() => edit({ kind: 'add', folder })}>
        <Plus />
        {t('bots.folders.add', 'Add bots or group chats')}
      </Item>
      <Item onSelect={() => edit({ kind: 'icon', folder })}>
        <Palette />
        {t('bots.folders.icon', 'Change icon')}
      </Item>
      <Item onSelect={() => edit({ kind: 'rename', folder })}>
        <Pencil />
        {t('bots.folders.rename', 'Rename folder')}
      </Item>
      <Separator />
      <Item disabled={index <= 0} onSelect={() => shift(-1)}>
        <ArrowUp />
        {t('bots.folders.up', 'Move up')}
      </Item>
      <Item disabled={index === layout.folders.length - 1} onSelect={() => shift(1)}>
        <ArrowDown />
        {t('bots.folders.down', 'Move down')}
      </Item>
      <Separator />
      <Item variant="destructive" onSelect={() => edit({ kind: 'delete', folder })}>
        <Trash2 />
        {t('bots.folders.delete', 'Delete folder')}
      </Item>
    </>
  )
}

function FoldedStatus({
  members,
  permissions,
  onReview
}: {
  members: Entry[]
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview) => void
}) {
  const t = useTranslate()
  const { count, waiting } = useFolderAttention(members, permissions)
  if (count) {
    return (
      <Button
        size="sm"
        variant="ghost"
        className="h-5 rounded-full bg-status-warning-background px-2 text-2xs text-status-warning-text"
        onClick={() => onReview(waiting())}
      >
        {count === 1
          ? t('bots.folders.one', '1 needs you')
          : t('bots.folders.many', '{{count}} need you', { count })}
      </Button>
    )
  }
  return members.some((e) => e.home.isUnread) ? (
    <span
      className="mx-1 size-1.5 rounded-full bg-chat-unread"
      role="img"
      aria-label={t('bots.chats.unread', 'Unread')}
    />
  ) : null
}

export function BotFolderRow({
  row,
  permissions,
  onReview,
  onPointerDown,
  dragging,
  filtered,
  showFilterHint = true
}: {
  row: FolderRow<Entry>
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview) => void
  onPointerDown?: PointerEventHandler<HTMLButtonElement>
  dragging: boolean
  filtered: boolean
  showFilterHint?: boolean
}) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  const { folder, members } = row
  const Chevron = folder.folded ? ChevronRight : ChevronDown
  return (
    <div data-bot-folder={folder.id} className={dragging ? 'opacity-50' : undefined}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="group/folder flex h-8 min-w-0 items-center gap-1 rounded-md hover:bg-sidebar-accent">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-full min-w-0 flex-1 justify-start gap-2 px-2.5 text-[13px] hover:bg-transparent has-[>svg]:px-2.5 dark:hover:bg-transparent [&_*]:pointer-events-none"
              aria-expanded={!folder.folded}
              title={folder.name}
              data-project-group-header-drag-handle=""
              onPointerDown={onPointerDown}
              onClick={() =>
                void saveFolders((l) => ({
                  ...l,
                  folders: l.folders.map((f) =>
                    f.id === folder.id ? { ...f, folded: !folder.folded } : f
                  )
                }))
              }
            >
              <FolderGlyph folder={folder} />
              <span className="truncate">{folder.name}</span>
              <span className="grid shrink-0 place-items-center text-2xs text-muted-foreground">
                <span className="col-start-1 row-start-1 group-hover/folder:opacity-0">
                  {members.length || null}
                </span>
                <Chevron
                  aria-hidden
                  className="col-start-1 row-start-1 size-3.5 opacity-0 group-hover/folder:opacity-100"
                />
              </span>
            </Button>
            {folder.folded && (
              <FoldedStatus members={members} permissions={permissions} onReview={onReview} />
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="mr-1 text-muted-foreground can-hover:opacity-0 can-hover:group-hover/folder:opacity-100 can-hover:focus-visible:opacity-100 can-hover:data-[state=open]:opacity-100"
                  aria-label={t('bots.folders.options', 'Options for {{name}}', {
                    name: folder.name
                  })}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <FolderActions row={row} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <FolderActions row={row} context />
        </ContextMenuContent>
      </ContextMenu>
      {!folder.folded && !members.length && (!filtered || showFilterHint) && (
        <div className="pl-3">
          {filtered ? (
            <p className="px-2.5 py-1 text-xs text-muted-foreground">
              {t('bots.options.noneMatch', 'No bots match these filters.')}
            </p>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2.5 text-left has-[>svg]:px-2.5 text-xs text-muted-foreground"
              onClick={() => menu?.edit({ kind: 'add', folder })}
            >
              <Plus className="size-3.5" />
              {t('bots.folders.add', 'Add bots or group chats')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
