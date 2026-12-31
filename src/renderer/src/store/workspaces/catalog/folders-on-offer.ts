import { useShallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaces } from './workspace-record-fields'

export function isThreadHomeOpen(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'activeWorkspaceKey'>,
  key: string
): boolean {
  return state.activeWorkspaceKey === key || (state.unifiedTabsByWorktree[key]?.length ?? 0) > 0
}

/** Folder workspaces to choose from. A deleted thread's folder stays on disk, but is not one of them. */
function selectFoldersOnOffer(
  state: Pick<AppState, 'folderWorkspaces' | 'unifiedTabsByWorktree' | 'activeWorkspaceKey'>
): FolderWorkspace[] {
  return selectFolderWorkspaces(state).filter(
    ({ id, projectGroupId }) =>
      !isThreadHomeRequestOrGroup(projectGroupId) || isThreadHomeOpen(state, folderWorkspaceKey(id))
  )
}

export function useFoldersOnOffer(): readonly FolderWorkspace[] {
  return useAppStoreFields(
    ['folderWorkspaces', 'unifiedTabsByWorktree', 'activeWorkspaceKey'],
    useShallow(selectFoldersOnOffer)
  )
}
