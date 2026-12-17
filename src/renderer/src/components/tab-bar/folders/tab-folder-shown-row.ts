import type { AppState } from '@/store/types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  buildTabFolderBuckets,
  UNGROUPED_BUCKET,
  type TabFolderBuckets
} from './tab-folder-buckets'
import { areTabFoldersEnabled } from '../../../../../shared/workspace-layout/tab-groups/tab-folder-settings'

/** The store fields the row reads; any app state is one. */
type ShownRowState = {
  settings: Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null
  groupsByWorktree: Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId' | 'folders'>[]>
  unifiedTabsByWorktree: Record<string, readonly Pick<Tab, 'id' | 'groupId' | 'isPinned'>[]>
}

/**
 * The row a group's strip shows, from the store: what closes, digit shortcuts, drops and new tabs
 * act on. The strip builds its row with the same function and inputs. Null when it shows one row.
 */
export function shownTabFolderBuckets(
  state: ShownRowState,
  worktreeId: string,
  groupId: string
): TabFolderBuckets | null {
  const group = state.groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
  if (!group?.folders?.length || !areTabFoldersEnabled(state)) {
    return null
  }
  const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.groupId === groupId
  )
  return buildTabFolderBuckets(
    tabs.map((tab) => tab.id),
    new Set(tabs.flatMap((tab) => (tab.isPinned ? [tab.id] : []))),
    group.folders,
    group.activeTabId ?? null
  )
}

/** The folder whose row the group's strip shows; null for the ungrouped row or a single row. */
export function shownTabFolderId(
  state: ShownRowState,
  worktreeId: string,
  groupId: string
): string | null {
  const buckets = shownTabFolderBuckets(state, worktreeId, groupId)
  return buckets && buckets.activeKey !== UNGROUPED_BUCKET ? buckets.activeKey : null
}

/**
 * A tab dropped on a group's strip takes the folder of the row it shows, not that of the stored
 * neighbors it lands between (the row hides other rows' tabs). With the setting off, a drop within
 * the group keeps the tab's folder and one into another group joins none. Empty where no folder is
 * involved, so main places it as it always has.
 */
export function droppedTabFolderId(
  state: ShownRowState,
  worktreeId: string,
  tabId: string,
  groupId: string
): { tabFolderId?: string | null } {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const source = groups.find((entry) =>
    entry.folders?.some((folder) => folder.tabIds.includes(tabId))
  )
  const ownFolder = source?.folders?.find((folder) => folder.tabIds.includes(tabId))
  const target = groups.find((entry) => entry.id === groupId)
  if (!ownFolder && !target?.folders?.length) {
    return {}
  }
  if (!areTabFoldersEnabled(state)) {
    return { tabFolderId: source?.id === groupId ? (ownFolder?.id ?? null) : null }
  }
  return { tabFolderId: shownTabFolderId(state, worktreeId, groupId) }
}
