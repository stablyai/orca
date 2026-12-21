import {
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEventHandler
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleHelp,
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
import { useTranslate, type Translate } from '@/i18n/use-translate'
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

/** The folder's total, worded for bots or for mixed bot and group-chat members. */
function folderSizeText(members: Entry[], t: Translate): string {
  const count = members.length
  return members.some((entry) => entry.kind === 'group')
    ? t('bots.folders.items', '{{count}} items', { count, defaultValue_one: '{{count}} item' })
    : t('bots.folders.size', '{{count}} bots', { count, defaultValue_one: '{{count}} bot' })
}

function FolderSize({ members, totalId }: { members: Entry[]; totalId: string }) {
  const t = useTranslate()
  return (
    <span id={totalId} className="min-w-0 truncate">
      {folderSizeText(members, t)}
    </span>
  )
}

/** The gap between the attention pill and the total, matching the line's `gap-1.5`. */
const TOTAL_GAP = 6

/** A folded folder's second line: the attention pill first, then the total only while it fits. */
function FoldedLine({
  members,
  permissions,
  onReview,
  totalId
}: {
  members: Entry[]
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview) => void
  totalId: string
}) {
  const t = useTranslate()
  const { count, waiting } = useFolderAttention(members, permissions)
  const total = folderSizeText(members, t)
  const lineRef = useRef<HTMLSpanElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const pillRef = useRef<HTMLButtonElement>(null)
  const [showsTotal, setShowsTotal] = useState(false)
  // The total appears only when its whole translated width, the pill and the gap fit.
  useLayoutEffect(() => {
    const line = lineRef.current
    const measure = measureRef.current
    if (!line || !measure) {
      return
    }
    const update = (): void => {
      const needed = Math.ceil(measure.getBoundingClientRect().width) + TOTAL_GAP
      const room = line.clientWidth - (pillRef.current?.offsetWidth ?? 0)
      setShowsTotal((shown) => {
        const fits = needed + 1 <= room
        return fits === shown ? shown : fits
      })
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(update)
    observer.observe(line)
    observer.observe(measure)
    // A language or font change can widen the pill while the total text stays the same.
    if (pillRef.current) {
      observer.observe(pillRef.current)
    }
    return () => observer.disconnect()
  }, [total, count])
  if (count === 0) {
    return <FolderSize members={members} totalId={totalId} />
  }
  const attention =
    count === 1
      ? t('bots.folders.one', '1 needs you')
      : t('bots.folders.many', '{{count}} need you', { count })
  // Four-digit counts outgrow the narrowest pill; the number and its name stay, the words go.
  const compact = count >= 1000
  const pill = (
    <button
      ref={pillRef}
      type="button"
      aria-label={attention}
      className="flex shrink-0 cursor-pointer items-center rounded-full bg-status-warning px-1 text-3xs leading-4 font-semibold text-black outline-none hover:bg-status-warning/90 focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-worktree-sidebar @min-[11rem]:px-1.5"
      onClick={(event) => {
        event.stopPropagation()
        onReview(waiting())
      }}
    >
      {compact ? (
        <>
          <CircleHelp className="mr-1 size-2.5" />
          <span className="tabular-nums">{count}</span>
        </>
      ) : (
        attention
      )}
    </button>
  )
  return (
    <span ref={lineRef} className="relative flex min-w-0 flex-1 items-center gap-1.5">
      <span ref={measureRef} aria-hidden className="invisible absolute whitespace-nowrap">
        {total}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>{pill}</TooltipTrigger>
        {!showsTotal && <TooltipContent side="bottom">{total}</TooltipContent>}
      </Tooltip>
      {/* Stays in the tree for assistive tech (the folder's description) while it is hidden. */}
      <span id={totalId} className={cn('min-w-0 truncate', !showsTotal && 'sr-only')}>
        {total}
      </span>
    </span>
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
  const totalId = useId()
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
              <div className="flex min-w-0 items-center">
                <button
                  type="button"
                  className={cn(
                    // Pointer events fall to the row, so a drag can start on the name.
                    'pointer-events-none min-w-0 flex-1 truncate rounded-sm text-left text-[13px] leading-5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    unread ? 'font-semibold' : 'font-medium'
                  )}
                  aria-expanded={!folder.folded}
                  aria-describedby={totalId}
                >
                  {folder.name}
                  {unread && <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span>}
                </button>
                {/* The slot stays at rest, so revealing the menu never moves the line below. */}
                <div
                  className="flex w-6 shrink-0 justify-end opacity-0 pointer-events-none group-hover/folder:pointer-events-auto group-hover/folder:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100"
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
              <div className="@container flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
                {folder.folded ? (
                  <FoldedLine
                    members={members}
                    permissions={permissions}
                    onReview={onReview}
                    totalId={totalId}
                  />
                ) : (
                  <FolderSize members={members} totalId={totalId} />
                )}
              </div>
            </div>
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
