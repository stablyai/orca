import React from 'react'
import { ChevronDown, Pencil, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type { BotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'

/** A folder's title line: click folds it, its menu renames or deletes it. */
export function BotSidebarFolderHeader({
  folder,
  count,
  onRename
}: {
  folder: BotSidebarFolder
  count: number
  onRename: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const updateFolder = useAppStore((s) => s.updateBotSidebarFolder)
  const deleteFolder = useAppStore((s) => s.deleteBotSidebarFolder)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          className="flex w-full min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 pt-2 pb-1 text-left text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          aria-expanded={!folder.collapsed}
          onClick={() => updateFolder(folder.id, { collapsed: !folder.collapsed })}
        >
          <ChevronDown
            className={cn('size-3 shrink-0 transition-transform', folder.collapsed && '-rotate-90')}
          />
          <span className="truncate">{folder.name}</span>
          <span className="ml-auto shrink-0 text-2xs tabular-nums">{count}</span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onSelect={onRename}>
          <Pencil className="size-3.5" />
          {t('bots.folders.rename', 'Rename folder…')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => deleteFolder(folder.id)}>
          <Trash2 className="size-3.5" />
          {t('bots.folders.delete', 'Delete folder')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
