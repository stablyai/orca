import { useRef, useState, type JSX } from 'react'
import { ChevronRight, Ellipsis, Folder, FolderOpen, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import type { BotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'

export function BotSidebarFolderHeader({
  folder,
  memberCount,
  renaming,
  onRenamingChange
}: {
  folder: BotSidebarFolder
  memberCount: number
  renaming: boolean
  onRenamingChange: (folderId: string | null) => void
}): JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const retainRenameFocus = useRef(false)
  const actionsLabel = t('bots.folders.actions', 'Folder actions for {{name}}', {
    name: folder.name
  })
  const startRename = (): void => {
    retainRenameFocus.current = true
    onRenamingChange(folder.id)
  }
  const keepRenameFocus = (event: Event): void => {
    if (!retainRenameFocus.current) {
      return
    }
    retainRenameFocus.current = false
    event.preventDefault()
  }
  const remove = (): void => appStoreActions.deleteBotSidebarFolder(folder.id)
  return (
    <div
      className="flex h-7 items-center gap-0.5 pr-0.5"
      data-bot-sidebar-entry={`folder:${folder.id}`}
      data-bot-sidebar-folder-id={folder.id}
      data-bot-sidebar-folder-target={folder.id}
      data-bot-sidebar-folder-header=""
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex h-7 min-w-0 flex-1 items-center">
            {renaming ? (
              <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 px-1.5">
                <FolderMark collapsed={folder.collapsed} />
                <FolderNameField folder={folder} onDone={() => onRenamingChange(null)} />
              </div>
            ) : (
              <button
                type="button"
                className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] text-sidebar-foreground hover:bg-sidebar-accent"
                aria-expanded={!folder.collapsed}
                aria-label={t('bots.folders.toggle', '{{name}}, {{total}} bots', {
                  name: folder.name,
                  total: memberCount
                })}
                onClick={() =>
                  appStoreActions.setBotSidebarFolderCollapsed(folder.id, !folder.collapsed)
                }
              >
                <FolderMark collapsed={folder.collapsed} />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                <span className="shrink-0 text-2xs text-muted-foreground">{memberCount}</span>
              </button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52" onCloseAutoFocus={keepRenameFocus}>
          <ContextMenuItem onSelect={startRename}>
            <Pencil className="size-3.5" />
            {t('bots.folders.rename', 'Rename folder')}
          </ContextMenuItem>
          <ContextMenuItem variant="destructive" onSelect={remove}>
            <Trash2 className="size-3.5" />
            {t('bots.folders.delete', 'Delete folder')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip open={menuOpen ? false : undefined}>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0"
                aria-label={actionsLabel}
                aria-haspopup="menu"
              >
                <Ellipsis className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {actionsLabel}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          side="bottom"
          sideOffset={6}
          onCloseAutoFocus={keepRenameFocus}
        >
          <DropdownMenuItem onSelect={startRename}>
            <Pencil className="size-3.5" />
            {t('bots.folders.rename', 'Rename folder')}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={remove}>
            <Trash2 className="size-3.5" />
            {t('bots.folders.delete', 'Delete folder')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function FolderMark({ collapsed }: { collapsed: boolean }): JSX.Element {
  return (
    <>
      <ChevronRight
        className={cn(
          'size-3 shrink-0 text-muted-foreground transition-transform',
          !collapsed && 'rotate-90'
        )}
      />
      {collapsed ? (
        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
      )}
    </>
  )
}

function FolderNameField({
  folder,
  onDone
}: {
  folder: BotSidebarFolder
  onDone: () => void
}): JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(folder.name)
  const cancelRef = useRef(false)
  const finish = (): void => {
    if (!cancelRef.current) {
      appStoreActions.renameBotSidebarFolder(folder.id, draft)
    }
    onDone()
  }
  return (
    <Input
      surface="inline"
      className="h-6 min-w-0 flex-1"
      value={draft}
      aria-label={t('bots.folders.name', 'Folder name')}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          cancelRef.current = true
          event.currentTarget.blur()
        }
      }}
    />
  )
}
