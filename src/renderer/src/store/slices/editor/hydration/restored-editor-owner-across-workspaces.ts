import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import { sanitizeRecentTabIds } from '../../tabs/tab-selection-history'
import {
  nextActiveIdAfterRemoval,
  removeEmptyEditorGroups,
  removeTabIdsFromGroup
} from '../file-ids/open-file-path-rekey'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import type { RestoredEditorTabState } from './restored-editor-owner-in-place'

type RestoredEditorWorkspaceMove = {
  sourceWorktreeId: string
  targetWorktreeId: string
  targetGroupId: string
  /** The file the target workspace shows afterwards. */
  shownFileId: string
  movedTabs: readonly Tab[]
  fileIdMigrations: ReadonlyMap<string, string>
  tabIdMigrations: ReadonlyMap<string, string>
  executionHostId: ExecutionHostId
}

/** Reown into another workspace: the tabs leave their source groups and append to one target group. */
export function moveRestoredEditorTabsToWorkspace(
  s: RestoredEditorTabState & Pick<AppState, 'openFiles'>,
  move: RestoredEditorWorkspaceMove
): RestoredEditorTabState {
  const { sourceWorktreeId, targetWorktreeId, targetGroupId, movedTabs, fileIdMigrations } = move
  const movedTabIds = new Set(movedTabs.map((tab) => tab.id))
  const arrivingTabs = movedTabs.map((tab) => ({
    ...tab,
    id: move.tabIdMigrations.get(tab.id) ?? tab.id,
    entityId: fileIdMigrations.get(tab.entityId) ?? tab.entityId,
    groupId: targetGroupId,
    worktreeId: targetWorktreeId,
    ...(tab.executionHostId ? { executionHostId: move.executionHostId } : {})
  }))
  const arrivingTabIds = arrivingTabs.map((tab) => tab.id)
  const arrivingTabIdSet = new Set(arrivingTabIds)
  const arrivingFileIds = arrivingTabs.map((tab) => tab.entityId)
  const source = removeTabsFromSourceGroups(s, sourceWorktreeId, movedTabIds)
  const targetGroups = s.groupsByWorktree[targetWorktreeId] ?? []
  const nextTargetGroups = appendTabsToTargetGroup(
    targetGroups,
    targetWorktreeId,
    targetGroupId,
    arrivingTabIds
  )
  const targetNeedsLayout = targetGroups.length === 0 || !s.layoutByWorktree[targetWorktreeId]
  const sourceActiveFileId = s.activeFileIdByWorktree[sourceWorktreeId]

  return {
    activeFileIdByWorktree: {
      ...s.activeFileIdByWorktree,
      ...(sourceActiveFileId && fileIdMigrations.has(sourceActiveFileId)
        ? {
            [sourceWorktreeId]:
              s.openFiles.find(
                (file) => !fileIdMigrations.has(file.id) && file.worktreeId === sourceWorktreeId
              )?.id ?? null
          }
        : {}),
      [targetWorktreeId]: move.shownFileId
    },
    activeGroupIdByWorktree: replaceRecordEntries(s.activeGroupIdByWorktree, [
      [sourceWorktreeId, source.activeGroupId],
      [targetWorktreeId, targetGroupId]
    ]),
    activeTabTypeByWorktree: {
      ...s.activeTabTypeByWorktree,
      [targetWorktreeId]: 'editor' as const
    },
    groupsByWorktree: replaceRecordEntries(s.groupsByWorktree, [
      [sourceWorktreeId, source.groups],
      [targetWorktreeId, nextTargetGroups]
    ]),
    layoutByWorktree: replaceRecordEntries(s.layoutByWorktree, [
      [sourceWorktreeId, source.layout ?? null],
      ...(targetNeedsLayout
        ? [[targetWorktreeId, { type: 'leaf', groupId: targetGroupId }] as const]
        : [])
    ]),
    tabBarOrderByWorktree: {
      ...s.tabBarOrderByWorktree,
      [sourceWorktreeId]: (s.tabBarOrderByWorktree[sourceWorktreeId] ?? []).filter(
        (id) => !fileIdMigrations.has(id) && !movedTabIds.has(id)
      ),
      [targetWorktreeId]: [
        ...(s.tabBarOrderByWorktree[targetWorktreeId] ?? []).filter(
          (id) => !arrivingFileIds.includes(id)
        ),
        ...arrivingFileIds
      ]
    },
    unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
      [
        sourceWorktreeId,
        (s.unifiedTabsByWorktree[sourceWorktreeId] ?? []).filter((tab) => !movedTabIds.has(tab.id))
      ],
      [
        targetWorktreeId,
        [
          // Why: a leftover target tab carrying a migrated id would duplicate the id the group order keeps only once.
          ...(s.unifiedTabsByWorktree[targetWorktreeId] ?? []).filter(
            (tab) => !arrivingTabIdSet.has(tab.id)
          ),
          ...arrivingTabs
        ]
      ]
    ])
  }
}

function removeTabsFromSourceGroups(
  s: RestoredEditorTabState,
  worktreeId: string,
  movedTabIds: Set<string>
): ReturnType<typeof removeEmptyEditorGroups> & { activeGroupId: string | null } {
  const previousGroups = s.groupsByWorktree[worktreeId] ?? []
  const remaining = removeEmptyEditorGroups(
    previousGroups,
    previousGroups.map((group) => {
      const tabOrder = group.tabOrder.filter((id) => !movedTabIds.has(id))
      const activeTabId =
        group.activeTabId && movedTabIds.has(group.activeTabId)
          ? nextActiveIdAfterRemoval(group.tabOrder, group.recentTabIds, movedTabIds)
          : group.activeTabId
      return {
        ...group,
        activeTabId,
        tabOrder,
        recentTabIds: sanitizeRecentTabIds(
          (group.recentTabIds ?? []).filter((id) => !movedTabIds.has(id)),
          tabOrder
        )
      }
    }),
    movedTabIds,
    s.layoutByWorktree[worktreeId]
  )
  const previousActiveGroupId = s.activeGroupIdByWorktree[worktreeId]
  const activeGroup =
    remaining.groups.find((group) => group.id === previousActiveGroupId) ?? remaining.groups[0]
  return { ...remaining, activeGroupId: activeGroup?.id ?? null }
}

function appendTabsToTargetGroup(
  groups: readonly TabGroup[],
  worktreeId: string,
  targetGroupId: string,
  arriving: readonly string[]
): TabGroup[] {
  const arrivingIds = new Set(arriving)
  const existing = groups.find((group) => group.id === targetGroupId)
  const target = existing ?? { id: targetGroupId, worktreeId, activeTabId: null, tabOrder: [] }
  const tabOrder = [...target.tabOrder.filter((id) => !arrivingIds.has(id)), ...arriving]
  const updated: TabGroup = {
    ...target,
    activeTabId: arriving.at(-1) ?? target.activeTabId,
    tabOrder,
    recentTabIds: sanitizeRecentTabIds([...(target.recentTabIds ?? []), ...arriving], tabOrder)
  }
  // Why: the migrated ids land in the target group only, so a sibling group holding the same id is left dangling.
  const next = groups.map((group) =>
    group.id === targetGroupId ? updated : removeTabIdsFromGroup(group, arrivingIds)
  )
  return existing ? next : [...next, updated]
}
