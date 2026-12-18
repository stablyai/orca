import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  getProjectGroupHeaderDragBucketKey,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import type { Bot } from '../../../../shared/bot-types'
import type { BotPreviewFacts } from '../../../../shared/bots/bot-collapsed-preview'
import {
  getBotSidebarFolderGroupKey,
  type BotSidebarFolders,
  type BotSidebarFolderPlacements
} from '../../../../shared/bots/bot-sidebar-folders'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-folds'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { groupMemberKeys } from './bot-group-members-dialog-roster'
import { summarizeBotSidebarFolders } from './bot-sidebar-folder-summary'
import {
  botSidebarFolderRowId,
  buildBotSidebarFolderRows,
  getBotSidebarMemberships,
  getBotSidebarSectionEndIndices,
  type BotSidebarTreeRow
} from '../../../../shared/bots/bot-sidebar-folder-rows'
import { getBotSidebarBodyLocation } from '../../../../shared/bots/bot-sidebar-body-location'

type SortableEntry = { id: string } & (
  | { kind: 'bot'; bot: { sidebarOrder?: number } }
  | { kind: 'group'; group: { sidebarOrder?: number } }
)

const EMPTY_FOLDERS: BotSidebarFolders = []
const EMPTY_PLACEMENTS: BotSidebarFolderPlacements = {}

export function useBotSidebarFolderRows<Entry extends SortableEntry>({
  entries,
  groups,
  bots,
  facts,
  windowScoped
}: {
  entries: readonly Entry[]
  groups: readonly BotGroup[]
  bots: readonly Bot[]
  facts: readonly (BotPreviewFacts & { bot: Bot })[]
  windowScoped: boolean
}) {
  const folders = useAppStoreKeyWhen(
    !windowScoped,
    'botSidebarFolders',
    (view) => view.folders,
    EMPTY_FOLDERS
  )
  const placements = useAppStoreKeyWhen(
    !windowScoped,
    'botSidebarFolders',
    (view) => view.placements,
    EMPTY_PLACEMENTS
  )
  const groupIds = useMemo(
    () => (windowScoped ? [] : groups.map(botSidebarEntryKey)),
    [groups, windowScoped]
  )
  const folderFoldKeys = useMemo(
    () => folders.map(({ id }) => getBotSidebarFolderGroupKey(id)),
    [folders]
  )
  const groupFoldKeys = useMemo(() => groupIds.map(getBotSidebarGroupFoldKey), [groupIds])
  const foldKeys = useMemo(
    () => [...folderFoldKeys, ...groupFoldKeys],
    [folderFoldKeys, groupFoldKeys]
  )
  const foldedKeys = useAppStoreKey(
    'collapsedGroups',
    useShallow((collapsedGroups) => foldKeys.filter((key) => collapsedGroups.has(key)))
  )
  const memberKeysByGroup = useMemo(
    () =>
      new Map(
        groups.map((group) => [
          botSidebarEntryKey(group),
          groupMemberKeys(group, botSidebarEntryKey)
        ])
      ),
    [groups]
  )
  const groupsByMember = useMemo(
    () => getBotSidebarMemberships(memberKeysByGroup),
    [memberKeysByGroup]
  )
  const membersByGroup = useMemo(() => {
    const byKey = new Map(bots.map((bot) => [botSidebarEntryKey(bot), bot]))
    return new Map(
      [...memberKeysByGroup].map(([groupId, keys]) => [
        groupId,
        keys.flatMap((key) => byKey.get(key) ?? [])
      ])
    )
  }, [bots, memberKeysByGroup])
  const folderSummaries = useMemo(
    () =>
      summarizeBotSidebarFolders(
        folders,
        placements,
        new Map(facts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
      ),
    [folders, placements, facts]
  )
  const bodyLocationByBotKey = useMemo(() => {
    const groupNames = new Map(groups.map((group) => [botSidebarEntryKey(group), group.name]))
    return new Map(
      bots.map((bot) => {
        const key = botSidebarEntryKey(bot)
        return [
          key,
          getBotSidebarBodyLocation({
            botKey: key,
            folders,
            placements,
            membershipGroupKeys: groupsByMember.get(key) ?? [],
            groupNames
          })
        ] as const
      })
    )
  }, [bots, folders, placements, groupsByMember, groups])
  const treeRows = useMemo<BotSidebarTreeRow<Entry>[]>(() => {
    if (windowScoped) {
      return entries.map((entry, bucketIndex) => ({
        kind: 'entry',
        entry,
        id: entry.id,
        depth: 0,
        parentId: null,
        bucketIndex
      }))
    }
    const folded = new Set(foldedKeys)
    return buildBotSidebarFolderRows({
      entries,
      folders,
      folderPlacements: placements,
      groupsByMember,
      isExpanded: (folderId) => !folded.has(getBotSidebarFolderGroupKey(folderId)),
      isGroupExpanded: (groupId) => !folded.has(getBotSidebarGroupFoldKey(groupId))
    })
  }, [entries, folders, placements, groupsByMember, foldedKeys, windowScoped])
  const sectionEndIndices = useMemo(() => getBotSidebarSectionEndIndices(treeRows), [treeRows])

  const { botIdsByBucket, dragItemById, folderIdsByBucket, folderDragItemById } = useMemo(() => {
    const buckets = new Map<string, string[]>()
    const items = new Map<string, ProjectGroupHeaderDragItem>()
    const folderBuckets = new Map<string, string[]>()
    const folderItems = new Map<string, ProjectGroupHeaderDragItem>()
    const siblingIndexes = new Map<string | null, number>()
    for (const folder of folders) {
      const parentGroupId = folder.parentId === null ? null : botSidebarFolderRowId(folder.parentId)
      const tabOrder = siblingIndexes.get(folder.parentId) ?? 0
      siblingIndexes.set(folder.parentId, tabOrder + 1)
      const rowId = botSidebarFolderRowId(folder.id)
      const item = { parentGroupId, tabOrder }
      folderItems.set(rowId, item)
      items.set(rowId, item)
      const bucket = getProjectGroupHeaderDragBucketKey(item)
      const siblings = folderBuckets.get(bucket) ?? []
      siblings.push(rowId)
      folderBuckets.set(bucket, siblings)
    }
    for (const row of treeRows) {
      if (row.kind === 'folder') {
        continue
      }
      const { entry, parentId } = row
      const owner = entry.kind === 'bot' ? entry.bot : entry.group
      const item = { parentGroupId: parentId, tabOrder: owner.sidebarOrder ?? -1 }
      items.set(row.id, item)
      if (row.kind === 'member') {
        continue
      }
      const bucket = getProjectGroupHeaderDragBucketKey(item)
      const siblings = buckets.get(bucket) ?? []
      siblings.push(entry.id)
      buckets.set(bucket, siblings)
    }
    return {
      botIdsByBucket: buckets,
      dragItemById: items,
      folderIdsByBucket: folderBuckets,
      folderDragItemById: folderItems
    }
  }, [folders, treeRows])
  return {
    folders,
    treeRows,
    botIdsByBucket,
    dragItemById,
    folderIdsByBucket,
    folderDragItemById,
    membersByGroup,
    groupsByMember,
    folderSummaries,
    bodyLocationByBotKey,
    sectionEndIndices,
    hasFolders: folders.length > 0
  }
}
