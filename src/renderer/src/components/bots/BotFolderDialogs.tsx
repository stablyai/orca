import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  addBotSidebarFolder,
  canMoveBotSidebarFolder,
  getBotSidebarFolderGroupKey,
  indexBotSidebarFolders,
  listBotSidebarFolders,
  moveBotSidebarFolder,
  removeBotSidebarFolder,
  renameBotSidebarFolder,
  withBotSidebarFolderPlacement
} from '../../../../shared/bots/bot-sidebar-folders'
import { moveBotSidebarGroup } from '../../../../shared/bots/bot-sidebar-group-parents'
import { BotFolderNameDialog } from './BotFolderNameDialog'
import { BotFolderBotsDialog } from './BotFolderBotsDialog'
import { BotFolderMoveDialog, botFolderDestinations } from './BotFolderMoveDialog'
import { BotFolderRemoveDialog } from './BotFolderRemoveDialog'
import { unfoldBotSidebarFolder } from './unfold-bot-sidebar-folders'

export type BotFolderDialogState =
  | { type: 'create'; parentId: string | null }
  | { type: 'rename'; folderId: string }
  | { type: 'move'; folderId: string }
  | { type: 'remove'; folderId: string }
  | { type: 'addBots'; folderId: string }
  | { type: 'moveEntriesToNewFolder'; entryKeys: readonly string[] }

export function BotFolderDialogs({
  state,
  onClose
}: {
  state: BotFolderDialogState
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const bots = useBots()
  const view = useAppStore((s) => s.botSidebarFolders)
  const setView = useAppStore((s) => s.setBotSidebarFolders)
  const foldersById = indexBotSidebarFolders(view.folders)
  const rootName = t('bots.folders.root', 'Top level')
  const closeOnDismiss = (open: boolean): void => {
    if (!open) {
      onClose()
    }
  }
  if (state.type === 'addBots') {
    const target = foldersById.get(state.folderId)
    if (!target) {
      return null
    }
    return (
      <BotFolderBotsDialog
        folder={target}
        folders={view.folders}
        placements={view.placements}
        bots={bots}
        onClose={onClose}
        onConfirm={async (entryKeys) => {
          await setView((current) => {
            if (!current.folders.some(({ id }) => id === target.id)) {
              throw new Error(
                t('bots.folders.destinationUnavailable', 'Destination folder is unavailable')
              )
            }
            let placements = current.placements
            for (const entryKey of entryKeys) {
              placements = withBotSidebarFolderPlacement(placements, entryKey, target.id)
            }
            return { ...current, placements }
          })
          unfoldBotSidebarFolder(target.id)
        }}
      />
    )
  }
  if (state.type === 'moveEntriesToNewFolder') {
    const count = state.entryKeys.length
    return (
      <BotFolderNameDialog
        open
        title={
          count > 1
            ? t('bots.folders.newFolderForBotsTitle', 'New folder for {{count}} bots', {
                count
              })
            : t('bots.folders.newFolderForBotTitle', 'New folder')
        }
        description={t(
          'bots.folders.newFolderDescription',
          'Create a folder and move the selected items into it.'
        )}
        nameLabel={t('bots.folders.nameLabel', 'Folder name')}
        confirmLabel={t('bots.folders.createAndMove', 'Create and move')}
        initialName=""
        onOpenChange={closeOnDismiss}
        onSubmit={async (name) => {
          const folderId = createNonSecureContextUuid()
          await setView((current) => {
            const folders = addBotSidebarFolder(current.folders, {
              id: folderId,
              name,
              parentId: null
            })
            if (!folders.some((folder) => folder.id === folderId)) {
              throw new Error(t('bots.folders.createFailed', 'Folder could not be created'))
            }
            let placements = current.placements
            let groupParents = current.groupParents
            for (const entryKey of state.entryKeys) {
              placements = withBotSidebarFolderPlacement(placements, entryKey, folderId)
              groupParents = moveBotSidebarGroup(groupParents, entryKey, null)
            }
            return { ...current, folders, placements, groupParents }
          })
          unfoldBotSidebarFolder(folderId)
        }}
      />
    )
  }
  if (state.type === 'create') {
    const parent = state.parentId ? foldersById.get(state.parentId) : undefined
    return (
      <BotFolderNameDialog
        open
        title={
          parent
            ? t('bots.folders.createChildTitle', 'New subfolder')
            : t('bots.folders.createTitle', 'New folder')
        }
        description={
          parent
            ? t('bots.folders.createChildDescription', 'Create a subfolder in {{name}}.', {
                name: parent.name
              })
            : t('bots.folders.createDescription', 'Create a folder in the Bots sidebar.')
        }
        nameLabel={t('bots.folders.nameLabel', 'Folder name')}
        confirmLabel={t('bots.folders.createConfirm', 'Create folder')}
        initialName=""
        onOpenChange={closeOnDismiss}
        onSubmit={async (name) => {
          await setView((current) => ({
            ...current,
            folders: addBotSidebarFolder(current.folders, {
              id: createNonSecureContextUuid(),
              name,
              parentId: state.parentId
            })
          }))
          if (state.parentId) {
            unfoldBotSidebarFolder(state.parentId)
          }
        }}
      />
    )
  }
  const target = foldersById.get(state.folderId)
  if (!target) {
    return null
  }
  if (state.type === 'rename') {
    return (
      <BotFolderNameDialog
        open
        title={t('bots.folders.renameTitle', 'Rename folder')}
        description={t('bots.folders.renameDescription', 'Choose a new name for {{name}}.', {
          name: target.name
        })}
        nameLabel={t('bots.folders.nameLabel', 'Folder name')}
        confirmLabel={t('bots.folders.renameConfirm', 'Save')}
        initialName={target.name}
        onOpenChange={closeOnDismiss}
        onSubmit={(name) =>
          setView((current) => ({
            ...current,
            folders: renameBotSidebarFolder(current.folders, target.id, name)
          }))
        }
      />
    )
  }
  if (state.type === 'move') {
    return (
      <BotFolderMoveDialog
        open
        title={t('bots.folders.moveTitle', 'Move folder')}
        description={t('bots.folders.moveDescription', 'Choose where {{name}} goes.', {
          name: target.name
        })}
        destinations={botFolderDestinations(
          listBotSidebarFolders(view.folders, target.id),
          rootName
        )}
        value={target.parentId}
        onOpenChange={closeOnDismiss}
        onMove={async (parentId) => {
          await setView((current) => {
            if (current.folders.find(({ id }) => id === target.id)?.parentId === parentId) {
              return current
            }
            if (!canMoveBotSidebarFolder(current.folders, target.id, parentId)) {
              throw new Error(t('bots.folders.invalidDestination', 'Invalid destination folder'))
            }
            return {
              ...current,
              folders: moveBotSidebarFolder(current.folders, target.id, parentId)
            }
          })
          if (parentId) {
            unfoldBotSidebarFolder(parentId)
          }
        }}
      />
    )
  }
  const parentName = target.parentId
    ? (foldersById.get(target.parentId)?.name ?? rootName)
    : rootName
  return (
    <BotFolderRemoveDialog
      open
      folderName={target.name}
      parentName={parentName}
      onOpenChange={closeOnDismiss}
      onConfirm={async () => {
        await setView((current) => ({
          ...current,
          ...removeBotSidebarFolder(current.folders, current.placements, target.id)
        }))
        const { collapsedGroups, setCollapsedGroups } = useAppStore.getState()
        const foldKey = getBotSidebarFolderGroupKey(target.id)
        if (collapsedGroups.has(foldKey)) {
          const next = new Set(collapsedGroups)
          next.delete(foldKey)
          setCollapsedGroups(recordCollapsedGroupChanges(collapsedGroups, next, [foldKey]))
        }
      }}
    />
  )
}
