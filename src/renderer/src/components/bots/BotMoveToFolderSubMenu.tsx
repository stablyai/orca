import { Check, FolderInput, FolderPlus } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  listBotSidebarFolders
} from '../../../../shared/bots/bot-sidebar-folders'
import { botErrorMessage } from './bot-presentation'
import { moveBotSidebarEntriesToFolder } from './unfold-bot-sidebar-folders'

export function BotMoveToFolderSubMenu({
  entryKeys,
  currentEntryKey,
  onNewFolder,
  isGroup = false,
  disabled = false
}: {
  entryKeys: readonly string[]
  currentEntryKey?: string
  onNewFolder?: (entryKeys: readonly string[]) => void
  isGroup?: boolean
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { folders, placements } = useAppStoreKey('botSidebarFolders')
  const foldersById = indexBotSidebarFolders(folders)
  const current =
    currentEntryKey === undefined
      ? undefined
      : getBotSidebarFolderPlacement(placements[currentEntryKey], foldersById)
  const destinations = listBotSidebarFolders(folders)
  const move = (folderId: string | null | undefined): void => {
    void moveBotSidebarEntriesToFolder(entryKeys, folderId).catch((error: unknown) =>
      toast.error(botErrorMessage(error))
    )
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={disabled}>
        <FolderInput className="size-3.5" />
        {entryKeys.length > 1
          ? t('bots.folders.moveBotsToFolder', 'Move {{count}} bots to folder', {
              count: entryKeys.length
            })
          : t('bots.folders.moveToFolder', 'Move to folder')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        <ContextMenuLabel>{t('bots.folders.moveToFolder', 'Move to folder')}</ContextMenuLabel>
        {!isGroup ? (
          <ContextMenuItem onSelect={() => move(undefined)}>
            {currentEntryKey !== undefined && current === undefined ? (
              <Check className="size-3.5" />
            ) : (
              <span className="size-3.5" />
            )}
            {t('bots.folders.defaultLocation', 'Default location')}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={() => move(null)}>
          {current === null ? <Check className="size-3.5" /> : <span className="size-3.5" />}
          {t('bots.folders.root', 'Top level')}
        </ContextMenuItem>
        {destinations.map(({ folder, depth }) => (
          <ContextMenuItem key={folder.id} onSelect={() => move(folder.id)} textValue={folder.name}>
            {current === folder.id ? <Check className="size-3.5" /> : <span className="size-3.5" />}
            <span className="truncate" style={{ paddingInlineStart: `min(${depth * 10}px, 40%)` }}>
              {folder.name}
            </span>
          </ContextMenuItem>
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onNewFolder?.(entryKeys)} disabled={!onNewFolder}>
          <FolderPlus className="size-3.5" />
          {t('bots.folders.newFolder', 'New folder…')}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
