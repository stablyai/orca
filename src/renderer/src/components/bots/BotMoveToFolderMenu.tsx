import React from 'react'
import { FolderInput, FolderPlus } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { botSidebarFolderOf } from '../../../../shared/bots/bot-sidebar-folders'
import {
  botSidebarFolderActions,
  openBotSidebarFolderDialog,
  useBotSidebarFolders
} from './bot-sidebar-folder-store'

const NO_FOLDER = ''

/** A bot row's "Move to folder" submenu: the folders, No folder, and New folder… that moves it there. */
export function BotMoveToFolderMenu({ botKey }: { botKey: string }): React.JSX.Element {
  const t = useTranslate()
  const state = useBotSidebarFolders()
  const current = botSidebarFolderOf(state, botKey) ?? NO_FOLDER
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <FolderInput className="size-3.5" />
        {t('bots.folders.moveTo', 'Move to folder')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="max-w-60 min-w-44">
        {/* Many folders in a short window scroll here; 14px leaves room for the menu's padding and border. */}
        <div className="max-h-[calc(var(--radix-context-menu-content-available-height)-14px)] overflow-y-auto scrollbar-sleek">
          <ContextMenuRadioGroup
            value={current}
            onValueChange={(folderId) =>
              botSidebarFolderActions.moveBot(botKey, folderId === NO_FOLDER ? null : folderId)
            }
          >
            {state.folders.map((folder) => (
              <ContextMenuRadioItem key={folder.id} value={folder.id}>
                <span className="truncate">{folder.name}</span>
              </ContextMenuRadioItem>
            ))}
            <ContextMenuRadioItem value={NO_FOLDER}>
              {t('bots.folders.noFolder', 'No folder')}
            </ContextMenuRadioItem>
          </ContextMenuRadioGroup>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => openBotSidebarFolderDialog({ kind: 'create', botKey })}>
            <FolderPlus className="size-3.5" />
            {t('bots.folders.newFolder', 'New folder…')}
          </ContextMenuItem>
        </div>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
