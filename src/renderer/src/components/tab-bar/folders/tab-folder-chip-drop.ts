import { useDroppable } from '@dnd-kit/core'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabDrop } from '../../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { isTabDragData } from '../../tab-group/drag/tab-drag-data'
import { areTabFoldersEnabled } from '../../../../../shared/workspace-layout/tab-groups/tab-folder-settings'

/** A rail chip as a drop target: a folder of a pane, or its ungrouped tabs (null). */
export type TabFolderChipDropData = {
  kind: 'tab-folder-chip'
  worktreeId: string
  groupId: string
  folderId: string | null
}

export function isTabFolderChipDropData(value: unknown): value is TabFolderChipDropData {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'tab-folder-chip'
  )
}

/** A tab dropped on a chip of its own pane changes folder; its place in the strip is main's. */
export type TabFolderDrop = {
  kind: 'folder'
  tabId: string
  groupId: string
  tabFolderId: string | null
}

type ChipDropState = {
  settings: Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null
  groupsByWorktree: Record<string, readonly Pick<TabGroup, 'id' | 'folders'>[]>
  unifiedTabsByWorktree: Record<string, readonly Pick<Tab, 'id' | 'groupId' | 'isPinned'>[]>
}

/**
 * What dropping a tab on a chip asks of main: a tab of the chip's pane joins that folder (or leaves
 * its folder on Other); a tab of another pane moves into the chip's pane and joins it in the same
 * write, at the end of the pane. Null when the drop changes nothing or is not this window's to make:
 * a pinned tab, the setting off, a teammate's workspace, or a folder the pane no longer holds.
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
  if (folderId !== null && !target.folders?.some((folder) => folder.id === folderId)) {
    return null
  }
  if (tab.groupId !== groupId) {
    return { kind: 'move', tabId, groupId, tabFolderId: folderId }
  }
  const current = target.folders?.find((folder) => folder.tabIds.includes(tabId))?.id ?? null
  return current === folderId ? null : { kind: 'folder', tabId, groupId, tabFolderId: folderId }
}

/** A chip's drop target, and whether the tab being dragged may land on it (`over`: it is there now). */
export function useTabFolderChipDrop(
  chip: TabFolderChipDropData,
  enabled: boolean
): { setNodeRef: (node: HTMLElement | null) => void; drop: 'none' | 'accepts' | 'over' } {
  const { setNodeRef, active, isOver } = useDroppable({
    id: `tab-folder-chip:${chip.groupId}:${chip.folderId ?? ''}`,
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
