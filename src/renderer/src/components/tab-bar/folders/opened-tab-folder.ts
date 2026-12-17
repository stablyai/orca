import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import { shownTabFolderId } from './tab-folder-shown-row'

/**
 * The folder a tab this window opens joins. Absent: the user opened it in this window, so it joins
 * the row its pane shows (none for Other). `{ fromTabId }`: it came from that tab, so it joins that
 * tab's folder, whichever row shows. null: neither, as for a restore or a tab main asked for.
 */
export type OpenedTabFolder = { fromTabId: string } | null

type OpenedTabFolderState = {
  settings: Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null
  groupsByWorktree: Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId' | 'folders'>[]>
  unifiedTabsByWorktree: Record<string, readonly Pick<Tab, 'id' | 'groupId' | 'isPinned'>[]>
}

/**
 * The `tabFolder` an open command carries for a new tab in `groupId`, read before the window draws
 * the tab (a drawn tab is active and would show its own row). Main applies it in the same write and
 * only when the new tab's group holds that folder.
 */
export function openedTabFolder(
  state: OpenedTabFolderState,
  worktreeId: string,
  groupId: string | undefined,
  opened: OpenedTabFolder | undefined
): { tabFolder?: { id: string } } {
  // A teammate's viewed workspace is theirs to group.
  if (!groupId || opened === null || !isOwnWorkspaceKey(worktreeId)) {
    return {}
  }
  const folderId =
    opened === undefined
      ? shownTabFolderId(state, worktreeId, groupId)
      : state.groupsByWorktree[worktreeId]
          ?.find((group) => group.id === groupId)
          ?.folders?.find((folder) => folder.tabIds.includes(opened.fromTabId))?.id
  return folderId ? { tabFolder: { id: folderId } } : {}
}
