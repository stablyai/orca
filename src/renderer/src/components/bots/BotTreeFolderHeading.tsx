import { useId, type CSSProperties, type KeyboardEventHandler, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Folder } from 'lucide-react'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { FolderGlyph } from './folders/BotFolderMenu'
import { botFolderSizeLabel } from './bot-folder-size-label'
import { BotTreeFolderFaces } from './BotTreeFolderFaces'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { BotSidebarTree } from './use-bot-sidebar-tree'

export function BotTreeFolderHeading({
  row,
  tree,
  unread,
  asking,
  needsYou,
  onKeyDown,
  menu,
  dragMemberCount
}: {
  row: FolderRow<Entry>
  tree: BotSidebarTree
  unread: boolean
  asking: readonly Entry[]
  needsYou: ReactNode
  onKeyDown: KeyboardEventHandler<HTMLButtonElement>
  menu: ReactNode
  dragMemberCount?: number
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const countLabelId = useId()
  const { folder, members } = row
  const Chevron = folder.folded ? ChevronRight : ChevronDown
  const countLabel = botFolderSizeLabel(members, t)
  const hideInDragPreview =
    dragMemberCount === undefined ? undefined : 'in-data-[worktree-sidebar-drag-preview]:hidden'
  const iconStyle: CSSProperties & { '--bot-tree-folder-color': string | undefined } = {
    '--bot-tree-folder-color': folder.color
  }
  return (
    <>
      <button
        type="button"
        className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
        aria-expanded={!folder.folded}
        aria-describedby={countLabelId}
        onKeyDown={onKeyDown}
      >
        <Chevron
          aria-hidden
          className="size-3.5 shrink-0 text-worktree-sidebar-foreground/60"
          data-bot-tree-folder-chevron=""
        />
        <span
          aria-hidden
          className="relative flex size-7 shrink-0 items-center justify-center"
          data-bot-tree-folder-icon=""
          style={iconStyle}
        >
          <Folder className="size-7" strokeWidth={1.25} />
          <span
            className="absolute inset-x-0.5 top-2.5 bottom-1 flex items-center justify-center rounded-sm border"
            data-bot-tree-folder-front=""
          >
            <FolderGlyph folder={{ icon: folder.icon }} className="size-3 text-3xs leading-3" />
          </span>
        </span>
        <span className="truncate text-[13px] leading-5 font-semibold">{folder.name}</span>
        {unread && (
          <span className="size-1.5 shrink-0 rounded-full bg-current">
            <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span>
          </span>
        )}
      </button>
      {needsYou && (
        <div className="contents in-data-[worktree-sidebar-drag-preview]:hidden">{needsYou}</div>
      )}
      {folder.folded && (
        <div className={cn('contents', hideInDragPreview)}>
          <BotTreeFolderFaces folderId={folder.id} members={asking} tree={tree} />
        </div>
      )}
      <div className="shrink-0 can-hover:w-0 can-hover:overflow-hidden can-hover:group-hover/bot-tree-folder:w-auto can-hover:focus-within:w-auto can-hover:has-[[data-state=open]]:w-auto">
        {menu}
      </div>
      <span
        className="min-w-5 shrink-0 rounded-full border border-worktree-sidebar-border bg-worktree-sidebar px-1 text-center text-2xs leading-4 text-worktree-sidebar-foreground/75 tabular-nums"
        title={countLabel}
        data-bot-tree-folder-count=""
      >
        <span aria-hidden className={hideInDragPreview}>
          {members.length.toLocaleString(locale)}
        </span>
        {dragMemberCount !== undefined && (
          <span aria-hidden className="hidden in-data-[worktree-sidebar-drag-preview]:inline">
            {dragMemberCount.toLocaleString(locale)}
          </span>
        )}
        <span id={countLabelId} className="sr-only">
          {countLabel}
        </span>
      </span>
    </>
  )
}
