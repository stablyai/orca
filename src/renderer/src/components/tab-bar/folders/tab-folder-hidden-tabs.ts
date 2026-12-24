import type { AppState } from '@/store/types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { areTabFoldersEnabled } from '../../../../../shared/workspace-layout/tab-groups/tab-folder-settings'
import { displayedTabNavOrder } from '@/components/bots/bot-home-tab-order'
import type { VisibleTabRef } from '@/lib/workspace/tabs/order/group-tab-order'
import { collapsedFolderTabIds } from './tab-folder-strip'

type FolderedState = {
  settings: Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null
  groupsByWorktree: Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId' | 'folders'>[]>
}

const NONE: ReadonlySet<string> = new Set()

/** The tabs a group's strip leaves out, which closes, digit shortcuts and tab cycling skip too. */
export function hiddenTabFolderTabs(
  state: FolderedState,
  worktreeId: string,
  groupId: string | undefined
): ReadonlySet<string> {
  const group = state.groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
  return group?.folders?.length && areTabFoldersEnabled(state)
    ? collapsedFolderTabIds(group.folders, group.activeTabId ?? null)
    : NONE
}

/** `tabs`, from any pane, without those a collapsed folder hides. A terminal the window has not placed
 *  yet has no `tabId`, so it is matched by its backing id. */
export function withoutHiddenTabFolderTabs<T extends { id: string; tabId?: string }>(
  state: FolderedState & {
    unifiedTabsByWorktree: Record<string, readonly Pick<Tab, 'id' | 'entityId'>[]>
  },
  worktreeId: string,
  tabs: readonly T[],
  pinnedHomeTabId: string | null
): T[] {
  const hidden = new Set(
    (state.groupsByWorktree[worktreeId] ?? []).flatMap((group) => [
      ...hiddenTabFolderTabs(state, worktreeId, group.id)
    ])
  )
  const hiddenEntityIds = new Set(
    (state.unifiedTabsByWorktree[worktreeId] ?? []).flatMap((tab) =>
      hidden.has(tab.id) ? [tab.entityId] : []
    )
  )
  return tabs.filter((tab) =>
    tab.tabId
      ? tab.tabId === pinnedHomeTabId || !hidden.has(tab.tabId)
      : !hiddenEntityIds.has(tab.id)
  )
}

/** `displayedTabNavOrder` as the strip draws it: without the tabs a collapsed folder hides. */
export function shownTabNavOrder(
  state: FolderedState &
    Pick<AppState, 'activeGroupIdByWorktree'> &
    Parameters<typeof displayedTabNavOrder>[0],
  worktreeId: string
): VisibleTabRef[] {
  const { refs, pinnedHomeTabId } = displayedTabNavOrder(state, worktreeId)
  const hidden = hiddenTabFolderTabs(state, worktreeId, state.activeGroupIdByWorktree[worktreeId])
  return hidden.size === 0
    ? refs
    : refs.filter((ref) => !ref.tabId || ref.tabId === pinnedHomeTabId || !hidden.has(ref.tabId))
}

/**
 * A tab dropped on the strip takes the folder of the tab under the pointer; past the end of a
 * folder's last tab (`pastEnd`) it takes none. With the setting off, a drop within the group keeps
 * the tab's folder and one into another group joins none. Empty where no folder is involved.
 */
export function droppedTabFolderId(
  state: FolderedState,
  worktreeId: string,
  tabId: string,
  groupId: string,
  over: { tabId: string; pastEnd: boolean }
): { tabFolderId?: string | null } {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const source = groups.find((entry) =>
    entry.folders?.some((folder) => folder.tabIds.includes(tabId))
  )
  const target = groups.find((entry) => entry.id === groupId)
  if (!source && !target?.folders?.length) {
    return {}
  }
  if (!areTabFoldersEnabled(state)) {
    const own = source?.folders?.find((folder) => folder.tabIds.includes(tabId))
    return { tabFolderId: source?.id === groupId ? (own?.id ?? null) : null }
  }
  const folder = target?.folders?.find((entry) => entry.tabIds.includes(over.tabId))
  const leaves =
    over.pastEnd && folder?.tabIds.findLast((memberId) => memberId !== tabId) === over.tabId
  return { tabFolderId: folder && !leaves ? folder.id : null }
}
