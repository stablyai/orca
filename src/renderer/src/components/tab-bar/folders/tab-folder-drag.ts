import type { DragEndEvent, DragMoveEvent } from '@dnd-kit/core'
import { useAppStore } from '@/store/index'
import type {
  TabGroup,
  TabMoveStep
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isTabDragData } from '../../tab-group/drag/tab-drag-data'
import { getDragPointer } from '../../tab-group/drag/tab-drag-pointer'
import type { HoveredTabInsertion } from '../../tab-group/drag/tab-insertion'
import { isTabFolderChipDropData } from './tab-folder-chip-drop'
import { sendTabFolderCommand } from './tab-folder-commands'
import { tabFolderDropId } from './tab-folder-strip'

/** A label being dragged: its whole folder moves within its pane. */
export type TabFolderDragData = {
  kind: 'tab-folder'
  worktreeId: string
  groupId: string
  folderId: string
}

export function isTabFolderDragData(value: unknown): value is TabFolderDragData {
  return (
    typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'tab-folder'
  )
}

type Side = 'left' | 'right'
type FolderedGroup = Pick<TabGroup, 'tabOrder' | 'folders'>

/** The steps that put a folder's tabs, in order, beside `anchorIds`; none when it is there already. */
export function tabFolderMoveSteps(
  group: FolderedGroup,
  folderId: string,
  anchorIds: readonly string[],
  side: Side
): TabMoveStep[] {
  const members = group.folders?.find((folder) => folder.id === folderId)?.tabIds ?? []
  const rest = group.tabOrder.filter((tabId) => !members.includes(tabId))
  const anchor = rest.indexOf((side === 'left' ? anchorIds[0] : anchorIds.at(-1)) ?? '')
  if (members.length === 0 || anchor === -1) {
    return []
  }
  const at = anchor + (side === 'right' ? 1 : 0)
  const next = [...rest.slice(0, at), ...members, ...rest.slice(at)]
  if (next.every((tabId, index) => tabId === group.tabOrder[index])) {
    return []
  }
  return members.map((tabId, index) => ({
    tabId,
    index: at + index,
    afterTabId: next[at + index - 1] ?? null,
    tabFolderId: folderId
  }))
}

type TabFolderDrop = { drag: TabFolderDragData; anchorIds: string[]; side: Side; shownAt: string }

/** A folder lands beside a tab, or beside another folder as a whole, never inside it. */
function resolveTabFolderDrop(event: DragMoveEvent | DragEndEvent): TabFolderDrop | null {
  const drag = event.active.data.current
  const over = event.over?.data.current
  const pointer = getDragPointer(event)
  if (
    !event.over ||
    !pointer ||
    !isTabFolderDragData(drag) ||
    !(isTabDragData(over) || isTabFolderChipDropData(over)) ||
    over.worktreeId !== drag.worktreeId ||
    over.groupId !== drag.groupId
  ) {
    return null
  }
  const group = useAppStore
    .getState()
    .groupsByWorktree[drag.worktreeId]?.find((entry) => entry.id === drag.groupId)
  const folder = group?.folders?.find((entry) =>
    isTabDragData(over) ? entry.tabIds.includes(over.unifiedTabId) : entry.id === over.folderId
  )
  if (!group || folder?.id === drag.folderId) {
    return null
  }
  const { rect } = event.over
  let side: Side = pointer.x < rect.left + rect.width / 2 ? 'left' : 'right'
  if (!folder) {
    if (!isTabDragData(over)) {
      return null
    }
    side = over.fixedFirst ? 'right' : side
    return { drag, anchorIds: [over.unifiedTabId], side, shownAt: over.visibleTabId }
  }
  if (isTabDragData(over)) {
    const slot = folder.tabIds.indexOf(over.unifiedTabId) + (side === 'right' ? 1 : 0)
    side = folder.collapsed || slot * 2 >= folder.tabIds.length ? 'right' : 'left'
  } else if (!folder.collapsed) {
    side = 'left'
  }
  return { drag, anchorIds: folder.tabIds, side, shownAt: tabFolderDropId(folder.id) }
}

export function resolveTabFolderInsertion(event: DragMoveEvent): HoveredTabInsertion | null {
  const drop = resolveTabFolderDrop(event)
  return drop && { groupId: drop.drag.groupId, visibleTabId: drop.shownAt, side: drop.side }
}

export function commitTabFolderDrag(event: DragEndEvent): void {
  const drop = resolveTabFolderDrop(event)
  if (!drop) {
    return
  }
  const { worktreeId, groupId, folderId } = drop.drag
  const group = useAppStore
    .getState()
    .groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
  const moves = group ? tabFolderMoveSteps(group, folderId, drop.anchorIds, drop.side) : []
  if (moves.length > 0) {
    sendTabFolderCommand(worktreeId, { type: 'moveTabs', toGroupId: groupId, moves })
  }
}
