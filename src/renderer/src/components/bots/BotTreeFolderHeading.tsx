import { useId, type CSSProperties, type KeyboardEventHandler, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, CircleAlert, Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { FolderGlyph } from './BotFolderMenu'
import { useFolderAttention, type FolderReview } from './bot-folder-attention'
import { botFolderSizeLabel } from './bot-folder-size-label'
import { BotTreeFolderFaces } from './BotTreeFolderFaces'
import type { FolderRow } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'
import type { BotSidebarTree } from './use-bot-sidebar-tree'

export function BotTreeFolderHeading({
  row,
  tree,
  unread,
  permissions,
  asking,
  onReview,
  onKeyDown,
  menu,
  dragMemberCount
}: {
  row: FolderRow<Entry>
  tree: BotSidebarTree
  unread: boolean
  permissions: ReadonlySet<string>
  asking: readonly Entry[]
  onReview: (review: FolderReview) => void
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
      {folder.folded && (
        <div className={cn('contents', hideInDragPreview)}>
          <TreeFolderAttention members={asking} permissions={permissions} onReview={onReview} />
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

function TreeFolderAttention({
  members,
  permissions,
  onReview
}: {
  members: readonly Entry[]
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview) => void
}) {
  const t = useTranslate()
  const { count, waiting } = useFolderAttention(members, permissions)
  if (!count) {
    return null
  }
  const label =
    count === 1
      ? t('bots.folders.one', '1 needs you')
      : t('bots.folders.many', '{{count}} need you', { count })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onReview(waiting())
          }}
        >
          <CircleAlert className="text-status-warning-text" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
