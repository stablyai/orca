import { useContext, type PointerEventHandler } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Ellipsis,
  Palette,
  Pencil,
  Plus,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
import { cn } from '@/lib/class-names'
import { FolderMenuContext, FolderGlyph, folderTint } from './BotFolderMenu'
import { BOT_SIDEBAR_ROW_CLASS_NAME } from './BotSidebarRow'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

function FolderActions({ row, context = false }: { row: FolderRow<Entry>; context?: boolean }) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  if (!menu) {
    return null
  }
  const { folder } = row
  const { rootIds, manualOrder, edit } = menu
  const index = rootIds.indexOf(row.id)
  const shift = (step: number) => {
    const target = rootIds[index + step]
    if (target) {
      void saveFolders((l) => reorderFolder(l, row.id, target, step > 0, manualOrder))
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
      <Item disabled={index === rootIds.length - 1} onSelect={() => shift(1)}>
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

function FolderSize({
  members,
  compact = false
}: {
  members: Entry[]
  /** At the narrowest widths the words give way, never the digits; the full text stays readable to assistive tech. */
  compact?: boolean
}) {
  const count = members.length
  const t = useTranslate()
  const text = members.some((entry) => entry.kind === 'group')
    ? t('bots.folders.items', '{{count}} items', { count, defaultValue_one: '{{count}} item' })
    : t('bots.folders.size', '{{count}} bots', { count, defaultValue_one: '{{count}} bot' })
  if (!compact) {
    return <span className="truncate">{text}</span>
  }
  return (
    <>
      <span className="min-w-0 truncate @max-[7rem]:sr-only">{text}</span>
      <span aria-hidden className="hidden shrink-0 tabular-nums @max-[7rem]:inline">
        {count}
      </span>
    </>
  )
}

/** A folded folder's second line: its size, then what waits on the owner as an attention pill. */
function FoldedLine({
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
  const attention =
    count === 0
      ? ''
      : count === 1
        ? t('bots.folders.one', '1 needs you')
        : t('bots.folders.many', '{{count}} need you', { count })
  return (
    <>
      <FolderSize members={members} compact={count > 0} />
      {count > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={attention}
              className="flex shrink-0 cursor-pointer items-center rounded-full bg-status-warning px-1.5 text-3xs leading-4 font-semibold text-black tabular-nums outline-none hover:bg-status-warning/90 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={(event) => {
                event.stopPropagation()
                onReview(waiting())
              }}
            >
              <span className="truncate @max-[7rem]:hidden">{attention}</span>
              <span aria-hidden className="hidden @max-[7rem]:inline">
                {count}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{attention}</TooltipContent>
        </Tooltip>
      )}
    </>
  )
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
  onPointerDown?: PointerEventHandler<HTMLElement>
  dragging: boolean
  filtered: boolean
  showFilterHint?: boolean
}) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  const { folder, members } = row
  const unread = folder.folded && members.some((e) => e.home.isUnread)
  return (
    <div data-bot-folder={folder.id} className={cn('rounded-lg', dragging && 'opacity-50')}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {/* A bot row's frame and two lines, so folders and bots share one height and left edge. */}
          <div
            // Wider than a bot row on the left; the padding keeps its icon on the bots' edge.
            className={cn(
              BOT_SIDEBAR_ROW_CLASS_NAME,
              'group/folder ml-0 pl-2.25 hover:bg-worktree-sidebar-accent'
            )}
            data-bot-folder-header=""
            data-project-group-header-drag-handle={onPointerDown ? '' : undefined}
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
            <span
              className={cn(
                'mr-2 flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md',
                !(typeof folder.icon !== 'string' && folder.icon.type === 'image') &&
                  'bg-foreground/[0.06]'
              )}
              style={typeof folder.icon === 'string' ? folderTint(folder.color) : undefined}
            >
              <FolderGlyph
                folder={folder}
                className={
                  typeof folder.icon === 'string'
                    ? undefined
                    : folder.icon.type === 'emoji'
                      ? 'size-5 text-lg'
                      : 'size-8 text-sm'
                }
              />
            </span>
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              <button
                type="button"
                className={cn(
                  // Pointer events fall to the row, so a drag can start on the name.
                  'pointer-events-none truncate rounded-sm text-left text-[13px] leading-5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  unread ? 'font-semibold' : 'font-medium'
                )}
                aria-expanded={!folder.folded}
              >
                {folder.name}
                {unread && <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span>}
              </button>
              <div className="@container flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
                {folder.folded ? (
                  <FoldedLine members={members} permissions={permissions} onReview={onReview} />
                ) : (
                  <FolderSize members={members} />
                )}
              </div>
            </div>
            {/* Menu clicks bubble here through the portal; they must not fold the folder. */}
            <div
              className="shrink-0 overflow-hidden can-hover:w-0 can-hover:group-hover/folder:w-auto can-hover:focus-within:w-auto can-hover:focus-within:overflow-visible can-hover:has-[[data-state=open]]:w-auto"
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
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
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              <ChevronDown
                aria-hidden
                className={cn('size-3.5 transition-transform', folder.folded && '-rotate-90')}
              />
            </span>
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
              variant="ghost-muted"
              size="menu"
              className="w-full justify-start text-left"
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
