import { useContext, type PointerEventHandler } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Ellipsis,
  FolderInput,
  FolderPlus,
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
import { saveFolders, toggleBotFolder } from './bot-folder-storage'
import { reorderFolder, type FolderRow } from './bot-sidebar-folders'
import { cn } from '@/lib/class-names'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import {
  FolderMenuContext,
  FolderGlyph,
  FolderSubmenu,
  folderTint,
  movePinByKey,
  PinItem
} from './BotFolderMenu'
import { saveBotPins } from './bot-pins'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'
import { SectionHeaderCollapseAffordance } from '@/components/sidebar/worktree-list/rows/SectionHeaderCollapseAffordance'
import type { useBotSidebarList } from './use-bot-sidebar-list'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from './BotRowText'
import { BOT_SIDEBAR_ROW_CLASS_NAME } from './BotSidebarRow'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

function FolderActions({ row, context = false }: { row: FolderRow<Entry>; context?: boolean }) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  if (!menu) {
    return null
  }
  const { folder, siblings } = row
  const { pins, manualOrder, edit, newBot } = menu
  const pinned = pins?.own?.has(row.id) === true
  const order = pinned ? pins.listed : siblings.filter((id) => !pins?.own?.has(id))
  const index = order.indexOf(row.id)
  const shift = (step: number) => {
    const target = order[index + step]
    if (pinned) {
      pins.shift(row.id, step)
    } else if (target) {
      void saveFolders((l) => reorderFolder(l, row.id, target, step > 0, manualOrder))
    }
  }
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      <PinItem id={row.id} Item={Item} />
      {newBot && (
        <Item onSelect={() => newBot(folder.id)}>
          <Plus />
          {t('bots.section.newBot', 'New bot')}
        </Item>
      )}
      <Item onSelect={() => edit({ kind: 'add', folder })}>
        <FolderInput />
        {t('bots.folders.add', 'Add bots or group chats')}
      </Item>
      <Item onSelect={() => edit({ kind: 'new', keys: [], parentId: folder.id })}>
        <FolderPlus />
        {t('bots.folders.newSubfolder', 'New subfolder')}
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
      <FolderSubmenu keys={[row.id]} context={context} />
      <Item disabled={index <= 0} onSelect={() => shift(-1)}>
        <ArrowUp />
        {t('bots.folders.up', 'Move up')}
      </Item>
      <Item disabled={index === -1 || index >= order.length - 1} onSelect={() => shift(1)}>
        <ArrowDown />
        {t('bots.folders.down', 'Move down')}
      </Item>
      {/* It would also break up the members this window does not show. */}
      {!isSecondaryAppWindow() && (
        <>
          <Separator />
          <Item variant="destructive" onSelect={() => edit({ kind: 'delete', folder })}>
            <Trash2 />
            {t('bots.folders.delete', 'Delete folder')}
          </Item>
        </>
      )}
    </>
  )
}

function FolderSize({ members }: { members: Entry[] }) {
  const count = members.length
  const t = useTranslate()
  return (
    <span className="truncate">
      {members.some((entry) => entry.kind === 'group')
        ? t('bots.folders.items', '{{count}} items', { count, defaultValue_one: '{{count}} item' })
        : t('bots.folders.size', '{{count}} bots', { count, defaultValue_one: '{{count}} bot' })}
    </span>
  )
}

/** A folded folder's second line: what waits on the owner, as a bot's line says it, else its size. */
function FoldedLine({
  members,
  asking = members,
  permissions,
  onReview,
  pinned = false
}: {
  members: Entry[]
  /** Those whose decisions no separate pinned row shows. */
  asking?: Entry[]
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview, pinned?: boolean) => void
  pinned?: boolean
}) {
  const t = useTranslate()
  const { count, waiting } = useFolderAttention(asking, permissions, pinned)
  if (!count) {
    return pinned ? null : <FolderSize members={members} />
  }
  return (
    <button
      type="button"
      className="min-w-0 cursor-pointer truncate rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onClick={(event) => {
        event.stopPropagation()
        onReview(waiting(), pinned)
      }}
    >
      {count === 1
        ? t('bots.folders.one', '1 needs you')
        : t('bots.folders.many', '{{count}} need you', { count })}
    </button>
  )
}

/** Heads the pinned rows. Folded, it says how many pins it holds and what waits on the owner. */
export function BotPinnedHeader({
  list,
  onReview
}: {
  list: ReturnType<typeof useBotSidebarList>
  onReview: (review: FolderReview, pinned?: boolean) => void
}) {
  const t = useTranslate()
  const { pinned, permissions } = list
  if (!pinned) {
    return null
  }
  const { folded, listed, reached } = pinned
  const toggle = () => saveBotPins(() => ({ folded: !folded }))
  return (
    <div data-bot-pins-header="" className="flex h-7 shrink-0 items-center gap-2 px-3 text-xs">
      <button
        type="button"
        aria-expanded={!folded}
        className="group flex items-center gap-1.5 rounded-sm text-[13px] leading-4 font-medium text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={toggle}
      >
        {t('auto.components.sidebar.worktree.list.groups.4aeefc5996', 'Pinned')}
        {folded && <span className="tabular-nums">{listed.length}</span>}
        <SectionHeaderCollapseAffordance collapsed={folded} highlightOnRowHover onToggle={toggle} />
      </button>
      {folded && (
        <FoldedLine members={reached} permissions={permissions} onReview={onReview} pinned />
      )}
    </div>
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
  const own = menu?.pins?.own
  const separate = own ? members.filter(({ id }) => own.has(id)) : []
  const asking = separate.length ? members.filter(({ id }) => !own?.has(id)) : members
  const elsewhere = poppedOutBotEntryKeys(members, useWindowOwnershipIndex())
  const unread = folder.folded && members.some((e) => e.home.isUnread)
  return (
    <div data-bot-folder={folder.id} className={cn('rounded-lg', dragging && 'opacity-50')}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {/* A bot row's frame and two lines, so folders and bots share one height and left edge. */}
          <div
            className={cn(
              BOT_SIDEBAR_ROW_CLASS_NAME,
              BOT_ROW_END_CLASS_NAME.card,
              'worktree-sidebar-card-hover'
            )}
            data-bot-folder-header=""
            data-project-group-header-drag-handle={onPointerDown ? '' : undefined}
            onPointerDown={onPointerDown}
            onClick={() => toggleBotFolder(folder)}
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
            <BotRowText
              fold={{ open: !folder.folded }}
              secondLine={
                <>
                  {elsewhere.size > 0 && (
                    // Only the floating copy of a drag shows this: what will really move.
                    <div className="hidden min-w-0 text-xs leading-4 text-muted-foreground in-data-[worktree-sidebar-drag-preview]:flex">
                      <FolderSize members={members.filter(({ id }) => !elsewhere.has(id))} />
                    </div>
                  )}
                  <div
                    className={cn(
                      'flex min-w-0 text-xs leading-4 text-muted-foreground',
                      elsewhere.size > 0 && 'in-data-[worktree-sidebar-drag-preview]:hidden'
                    )}
                  >
                    {folder.folded ? (
                      <FoldedLine
                        members={members}
                        asking={asking}
                        permissions={permissions}
                        onReview={onReview}
                      />
                    ) : (
                      <FolderSize members={members} />
                    )}
                  </div>
                </>
              }
              menu={
                // Menu clicks bubble here through the portal; they must not fold the folder.
                <div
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
              }
            >
              <button
                type="button"
                className={cn(
                  // Pointer events fall to the row, so a drag can start on the name.
                  'pointer-events-none min-w-0 truncate rounded-sm text-left text-[13px] leading-5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  // A read bot's grey, and an unread one's weight.
                  unread ? 'font-semibold text-foreground' : 'font-normal text-foreground/80'
                )}
                aria-expanded={!folder.folded}
                onKeyDown={(event) => movePinByKey(event, menu?.pins ?? null, row.id)}
              >
                {folder.name}
                {unread && <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span>}
              </button>
            </BotRowText>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <FolderActions row={row} context />
        </ContextMenuContent>
      </ContextMenu>
      {!folder.folded && separate.length > 0 && (
        <div className="flex flex-wrap gap-x-2 py-1 pl-5 text-xs text-muted-foreground">
          {t('bots.pins.also', 'Also pinned:')}
          {separate.map((entry) => (
            <Button
              key={entry.id}
              variant="link"
              size="inlineText"
              onClick={() =>
                revealBotSidebarRow({
                  sidebarKey: entry.id,
                  isCurrent: () => true,
                  focusName: true
                })
              }
            >
              {(entry.kind === 'bot' ? entry.bot : entry.group).name}
            </Button>
          ))}
        </div>
      )}
      {!folder.folded && !row.hasChildren && !members.length && (!filtered || showFilterHint) && (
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
