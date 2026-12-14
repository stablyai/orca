import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBotHostIds, readBots } from '@/lib/bot-catalog-snapshot'
import { withKeptBotHomes } from '@/lib/bot-host-kept-homes'
import { getBotHomes } from '../../../../shared/bots/bot-homes'
import {
  canMoveBotSidebarFolder,
  getBotSidebarFolderGroupKey,
  getBotSidebarFolderPathIds,
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  moveBotSidebarFolder,
  withBotSidebarFolderPlacement
} from '../../../../shared/bots/bot-sidebar-folders'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-folds'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { groupMemberKeys } from './bot-group-members-dialog-roster'

function unfoldKeys(keys: readonly string[]): void {
  const { collapsedGroups, setCollapsedGroups } = useAppStore.getState()
  const folded = keys.filter((key) => collapsedGroups.has(key))
  if (folded.length > 0) {
    const next = new Set(collapsedGroups)
    for (const key of folded) {
      next.delete(key)
    }
    setCollapsedGroups(recordCollapsedGroupChanges(collapsedGroups, next, folded))
  }
}

export function unfoldBotSidebarFolder(folderId: string): void {
  const { folders } = useAppStore.getState().botSidebarFolders
  unfoldKeys(getBotSidebarFolderPathIds(folders, folderId).map(getBotSidebarFolderGroupKey))
}

export async function moveBotSidebarFolderTo(
  folderId: string,
  parentId: string | null
): Promise<void> {
  await useAppStore.getState().setBotSidebarFolders((current) => {
    if (current.folders.find(({ id }) => id === folderId)?.parentId === parentId) {
      return current
    }
    if (!canMoveBotSidebarFolder(current.folders, folderId, parentId)) {
      throw new Error(translate('bots.folders.invalidDestination', 'Invalid destination folder'))
    }
    return { ...current, folders: moveBotSidebarFolder(current.folders, folderId, parentId) }
  })
  if (parentId !== null) {
    unfoldBotSidebarFolder(parentId)
  }
}

/** Moves one or more sidebar entries together into a folder. */
export async function moveBotSidebarEntriesToFolder(
  entryKeys: readonly string[],
  folderId: string | null | undefined
): Promise<void> {
  await useAppStore.getState().setBotSidebarFolders((view) => {
    if (typeof folderId === 'string' && !view.folders.some((folder) => folder.id === folderId)) {
      throw new Error(
        translate('bots.folders.destinationUnavailable', 'Destination folder is unavailable')
      )
    }
    let placements = view.placements
    for (const entryKey of [...new Set(entryKeys)].filter((key) => key !== '__proto__')) {
      placements = withBotSidebarFolderPlacement(placements, entryKey, folderId)
    }
    return placements === view.placements ? view : { ...view, placements }
  })
  if (typeof folderId === 'string') {
    unfoldBotSidebarFolder(folderId)
  } else {
    for (const entryKey of entryKeys) {
      unfoldBotSidebarEntry(entryKey)
    }
  }
}

export function unfoldBotSidebarEntry(
  entryKey: string,
  additionalKeys: Iterable<string> = [BOTS_GROUP_KEY],
  includeFolders = true
): void {
  if (!includeFolders) {
    unfoldKeys([...additionalKeys])
    return
  }
  const state = useAppStore.getState()
  const { folders, placements } = state.botSidebarFolders
  const placement = getBotSidebarFolderPlacement(
    placements[entryKey],
    indexBotSidebarFolders(folders)
  )
  if (placement !== undefined) {
    const folderKeys = getBotSidebarFolderPathIds(folders, placement).map(
      getBotSidebarFolderGroupKey
    )
    unfoldKeys([...additionalKeys, ...folderKeys])
    return
  }

  const homes = withKeptBotHomes(selectFolderWorkspaces(state) ?? [], readBotHostIds(), readBots())
  const groupRows = getBotHomes(readBotGroups(), homes).map(({ bot }) => bot)
  const containingGroup = groupRows
    .filter((group) => groupMemberKeys(group, botSidebarEntryKey).includes(entryKey))
    .map(botSidebarEntryKey)
    .sort()[0]
  const groupKeys = containingGroup ? [getBotSidebarGroupFoldKey(containingGroup)] : []
  const groupPlacement = containingGroup
    ? getBotSidebarFolderPlacement(placements[containingGroup], indexBotSidebarFolders(folders))
    : undefined
  const groupFolderKeys =
    typeof groupPlacement === 'string'
      ? getBotSidebarFolderPathIds(folders, groupPlacement).map(getBotSidebarFolderGroupKey)
      : []
  unfoldKeys([...additionalKeys, ...groupFolderKeys, ...groupKeys])
}
