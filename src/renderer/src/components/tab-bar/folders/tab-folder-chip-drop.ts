import { useDroppable } from '@dnd-kit/core'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabDrop } from '../../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { isTabDragData } from '../../tab-group/drag/tab-drag-data'
import { areTabFoldersEnabled } from '../../../../../shared/workspace-layout/tab-groups/tab-folder-settings'

/** A folder's label as a drop target. */
export type TabFolderChipDropData = {
  kind: 'tab-folder-chip'
  worktreeId: string
  groupId: string
  folderId: string
}

export function isTabFolderChipDropData(value: unknown): value is TabFolderChipDropData {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'tab-folder-chip'
  )
}

/** A tab dropped on a label of its own pane joins that folder, at the end of its tabs. */
export type TabFolderDrop = {
  kind: 'folder'
  tabId: string
  groupId: string
  tabFolderId: string
}

type ChipDropState = {
  settings: Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null
  groupsByWorktree: Record<string, readonly Pick<TabGroup, 'id' | 'tabOrder' | 'folders'>[]>
  unifiedTabsByWorktree: Record<string, readonly Pick<Tab, 'id' | 'groupId' | 'isPinned'>[]>
}

/**
 * What dropping a tab on a label asks of main: a tab of the label's pane joins that folder; a tab of
 * another pane moves into the label's pane and joins it in the same write. Null when the drop changes
 * nothing or is not this window's to make: a pinned tab, the setting off, a teammate's workspace, or
 * a folder the pane no longer holds.
 */
export function tabFolderChipDrop(
  state: ChipDropState,
  tabId: string,
  chip: TabFolderChipDropData
): TabFolderDrop | Extract<TabDrop, { kind: 'move' }> | null {
  const { worktreeId, groupId, folderId } = chip
  if (!areTabFoldersEnabled(state) || !isOwnWorkspaceKey(worktreeId)) {
    return null
  }
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const target = groups.find((entry) => entry.id === groupId)
  if (!tab || tab.isPinned || !target) {
    return null
  }
  const folder = target.folders?.find((entry) => entry.id === folderId)
  if (!folder) {
    return null
  }
  if (tab.groupId !== groupId) {
    return { kind: 'move', tabId, groupId, tabFolderId: folderId }
  }
  return folder.tabIds.includes(tabId)
    ? null
    : { kind: 'folder', tabId, groupId, tabFolderId: folderId }
}

/** Whether a drop that leaves the tab's place alone still changes its folder. */
export function changesTabFolder(
  group: Pick<TabGroup, 'folders'>,
  tabId: string,
  dropped: { tabFolderId?: string | null }
): boolean {
  const current = group.folders?.find((folder) => folder.tabIds.includes(tabId))?.id ?? null
  return dropped.tabFolderId !== undefined && dropped.tabFolderId !== current
}

/** A label's drop target, and whether the tab being dragged may land on it (`over`: it is there now). */
export function useTabFolderChipDrop(
  chip: TabFolderChipDropData,
  enabled: boolean
): { setNodeRef: (node: HTMLElement | null) => void; drop: 'none' | 'accepts' | 'over' } {
  const { setNodeRef, active, isOver } = useDroppable({
    id: `tab-folder-chip:${chip.groupId}:${chip.folderId}`,
    data: chip,
    disabled: !enabled
  })
  const dragged = enabled && isTabDragData(active?.data.current) ? active.data.current : null
  const accepts = useAppStoreFieldsWhen(
    dragged !== null && dragged.worktreeId === chip.worktreeId,
    ['settings', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) => dragged !== null && tabFolderChipDrop(state, dragged.unifiedTabId, chip) !== null,
    false
  )
  return { setNodeRef, drop: !accepts ? 'none' : isOver ? 'over' : 'accepts' }
}
