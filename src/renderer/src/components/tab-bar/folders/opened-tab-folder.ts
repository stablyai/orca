import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import { areTabFoldersEnabled } from '../../../../../shared/workspace-layout/tab-groups/tab-folder-settings'

/**
 * The folder a tab this window opens joins. `{ fromTabId }`: it came from that tab, so it joins that
 * tab's folder. Absent (a new tab) or null (a restore, or a tab main asked for): none.
 */
export type OpenedTabFolder = { fromTabId: string } | null

type OpenedTabFolderState = {
  settings: Pick<NonNullable<AppState['settings']>, 'tabFoldersEnabled'> | null
  groupsByWorktree: Record<string, readonly Pick<TabGroup, 'id' | 'folders'>[]>
}

/** The `tabFolder` an open command carries for a new tab in `groupId`. Main applies it in the same
 *  write, only when the new tab's group holds that folder. */
export function openedTabFolder(
  state: OpenedTabFolderState,
  worktreeId: string,
  groupId: string | undefined,
  opened: OpenedTabFolder | undefined
): { tabFolder?: { id: string } } {
  // A teammate's viewed workspace is theirs to group.
  if (!groupId || !opened || !isOwnWorkspaceKey(worktreeId) || !areTabFoldersEnabled(state)) {
    return {}
  }
  const folderId = state.groupsByWorktree[worktreeId]
    ?.find((group) => group.id === groupId)
    ?.folders?.find((folder) => folder.tabIds.includes(opened.fromTabId))?.id
  return folderId ? { tabFolder: { id: folderId } } : {}
}
