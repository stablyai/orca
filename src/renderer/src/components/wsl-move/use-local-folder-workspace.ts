import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { resolveFolderWorkspaceHost } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

/** This computer's folder workspace with that id, if there is one. */
export function useLocalFolderWorkspace(folderWorkspaceId: string): FolderWorkspace | undefined {
  return useAppStoreFields(['folderWorkspaces', 'repos', 'projectGroups'], (s) => {
    const entry = selectFolderWorkspaces(s).find((row) => row.id === folderWorkspaceId)
    // Main's rule: this row alone, as another host may hold a folder workspace with the same id.
    return entry &&
      resolveFolderWorkspaceHost(
        { repos: s.repos, projectGroups: s.projectGroups, folderWorkspaces: [entry] },
        entry.id
      ).kind === 'local'
      ? entry
      : undefined
  })
}
