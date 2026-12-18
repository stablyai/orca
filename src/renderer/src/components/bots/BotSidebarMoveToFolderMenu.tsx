import type { JSX } from 'react'
import { FolderInput } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { folderIdOfBotSidebarEntry } from '../../../../shared/bots/bot-sidebar-folders'

/** "Move to folder" for a bot or group row. Hidden until a folder exists. */
export function BotSidebarMoveToFolderItems({ entryId }: { entryId: string }): JSX.Element | null {
  const t = useTranslate()
  const folders = useAppStoreKey('botSidebarFolders')
  if (!folders || folders.folders.length === 0) {
    return null
  }
  const current = folderIdOfBotSidebarEntry(folders, entryId)
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <FolderInput className="size-3.5" />
        {t('bots.folders.moveTo', 'Move to folder')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        <div className="max-h-(--radix-context-menu-content-available-height) overflow-x-hidden overflow-y-auto scrollbar-sleek">
          <ContextMenuItem
            disabled={current === null}
            onSelect={() => appStoreActions.moveBotSidebarEntryToFolder(entryId, null)}
          >
            {t('bots.folders.noFolder', 'No folder')}
          </ContextMenuItem>
          {folders.folders.map((folder) => (
            <ContextMenuItem
              key={folder.id}
              disabled={folder.id === current}
              onSelect={() => appStoreActions.moveBotSidebarEntryToFolder(entryId, folder.id)}
            >
              {folder.name}
            </ContextMenuItem>
          ))}
        </div>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
