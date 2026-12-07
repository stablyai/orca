import React from 'react'
import { Folder, FolderInput, FolderMinus } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

/** A bot menu's folder moves; nothing until a folder exists. */
export function BotSidebarFolderMenuItems({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const folders = useAppStore((s) => s.botSidebarFolders)
  const moveBot = useAppStore((s) => s.moveBotToSidebarFolder)
  if (folders.length === 0) {
    return null
  }
  const botKey = botSidebarEntryKey(bot)
  const current = folders.find((folder) => folder.botKeys.includes(botKey))
  return (
    <>
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <FolderInput className="size-3.5" />
          {t('bots.folders.moveTo', 'Move to folder')}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {folders.map((folder) => (
            <ContextMenuItem
              key={folder.id}
              disabled={folder.id === current?.id}
              onSelect={() => moveBot(botKey, folder.id)}
            >
              <Folder className="size-3.5" />
              <span className="max-w-48 truncate">{folder.name}</span>
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
      {current ? (
        <ContextMenuItem onSelect={() => moveBot(botKey, null)}>
          <FolderMinus className="size-3.5" />
          {t('bots.folders.remove', 'Remove from folder')}
        </ContextMenuItem>
      ) : null}
    </>
  )
}
