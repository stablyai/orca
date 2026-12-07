import React from 'react'
import { ProjectGroupNameDialog } from '@/components/sidebar/worktree-list/rows/ProjectGroupNameDialog'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { BotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'

/** Names a new folder, or renames `folder`. */
export function BotSidebarFolderNameDialog({
  folder,
  onClose
}: {
  folder: BotSidebarFolder | 'new'
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const createFolder = useAppStore((s) => s.createBotSidebarFolder)
  const updateFolder = useAppStore((s) => s.updateBotSidebarFolder)
  const creating = folder === 'new'
  return (
    <ProjectGroupNameDialog
      open
      title={
        creating
          ? t('bots.folders.newTitle', 'New folder')
          : t('bots.folders.renameTitle', 'Rename folder')
      }
      description={t(
        'bots.folders.description',
        'Folders only organize this list. Bots in a folder don’t talk to each other.'
      )}
      nameLabel={t('bots.folders.nameLabel', 'Folder name')}
      initialName={creating ? '' : folder.name}
      confirmLabel={creating ? t('bots.folders.create', 'Create') : t('bots.folders.save', 'Save')}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      onSubmit={(name) => (creating ? createFolder(name) : updateFolder(folder.id, { name }))}
    />
  )
}
