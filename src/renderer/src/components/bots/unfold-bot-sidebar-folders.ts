import { useAppStore } from '@/store'
import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBotHostIds, readBots } from '@/lib/bot-catalog-snapshot'
import { withKeptBotHomes } from '@/lib/bot-host-kept-homes'
import { getBotHomes } from '../../../../shared/bots/bot-homes'
import {
  getBotSidebarFolderGroupKey,
  getBotSidebarFolderPathIds,
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  withBotSidebarFolderPlacement
} from '../../../../shared/bots/bot-sidebar-folders'
import {
  getBotSidebarGroupFoldKey,
  getBotSidebarGroupPath,
  moveBotSidebarGroup
} from '../../../../shared/bots/bot-sidebar-group-parents'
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

export async function moveBotGroupInSidebar(
  entryKey: string,
  parentKey: string | null
): Promise<void> {
  await useAppStore.getState().setBotSidebarFolders((view) => {
    const groupParents = moveBotSidebarGroup(view.groupParents, entryKey, parentKey)
    if (parentKey !== (groupParents[entryKey] ?? null)) {
      throw new Error('Invalid parent group')
    }
    const placements = withBotSidebarFolderPlacement(view.placements, entryKey, undefined)
    return groupParents === view.groupParents && placements === view.placements
      ? view
      : { ...view, groupParents, placements }
  })
  if (parentKey !== null) {
    const { groupParents } = useAppStore.getState().botSidebarFolders
    unfoldKeys(getBotSidebarGroupPath(groupParents, parentKey).map(getBotSidebarGroupFoldKey))
  }
}

/** Moves one or more sidebar entries together; a group loses its room parent when it enters a folder. */
export async function moveBotSidebarEntriesToFolder(
  entryKeys: readonly string[],
  folderId: string | null | undefined
): Promise<void> {
  await useAppStore.getState().setBotSidebarFolders((view) => {
    if (typeof folderId === 'string' && !view.folders.some((folder) => folder.id === folderId)) {
      throw new Error('Destination folder is unavailable')
    }
    const keys = [...new Set(entryKeys)].filter((key) => key !== '__proto__')
    let placements = view.placements
    let groupParents = view.groupParents
    for (const entryKey of keys) {
      placements = withBotSidebarFolderPlacement(placements, entryKey, folderId)
      if (folderId !== undefined && Object.hasOwn(groupParents, entryKey)) {
        if (groupParents === view.groupParents) {
          groupParents = { ...groupParents }
        }
        delete (groupParents as Record<string, string>)[entryKey]
      }
    }
    return placements === view.placements && groupParents === view.groupParents
      ? view
      : { ...view, placements, groupParents }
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
  additionalKeys: Iterable<string> = [BOTS_GROUP_KEY]
): void {
  const state = useAppStore.getState()
  const { folders, placements, groupParents } = state.botSidebarFolders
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
  const isGroup = groupRows.some((group) => botSidebarEntryKey(group) === entryKey)
  const containingGroup = isGroup
    ? groupParents[entryKey]
    : groupRows
        .filter((group) => groupMemberKeys(group, botSidebarEntryKey).includes(entryKey))
        .map(botSidebarEntryKey)
        .sort()[0]
  const groupKeys = containingGroup
    ? getBotSidebarGroupPath(groupParents, containingGroup).map(getBotSidebarGroupFoldKey)
    : []
  unfoldKeys([...additionalKeys, ...groupKeys])
}
