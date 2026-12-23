import { createContext, useCallback, useContext, useMemo } from 'react'
import { fileExplorerOwnerReadOnly } from '../tree/file-explorer-types'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getFileExplorerOperationOwnerFromState } from './file-explorer-operation-owner'
import { useBotExplorer } from './use-bot-explorer'

// Files belong to the browsed workspace. Only their tabs are placed on the Bot page.
export function useFileExplorerWorkspace() {
  const pageId = useAppStoreKey('activeWorktreeId')
  const botExplorer = useBotExplorer()
  const worktreeId = botExplorer?.effectiveWorktreeId ?? pageId
  const placementWorkspaceId = botExplorer && worktreeId !== pageId ? botExplorer.home : undefined
  const owner = useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((state) => getFileExplorerOperationOwnerFromState(state, worktreeId))
  )
  return useMemo(
    () => ({ worktreeId, placementWorkspaceId, owner, botExplorer }),
    [worktreeId, placementWorkspaceId, owner, botExplorer]
  )
}

export const FileExplorerWorkspace = createContext<ReturnType<typeof useFileExplorerWorkspace>>({
  worktreeId: null,
  placementWorkspaceId: undefined,
  owner: { kind: 'unresolved' },
  botExplorer: null
})

export function useExplorerOpenFile(): typeof appStoreActions.openFile {
  const { placementWorkspaceId, owner } = useContext(FileExplorerWorkspace)
  return useCallback(
    (file, options) =>
      appStoreActions.openFile(
        fileExplorerOwnerReadOnly(owner) ? { ...file, readOnly: true } : file,
        placementWorkspaceId ? { ...options, placementWorkspaceId } : options
      ),
    [owner, placementWorkspaceId]
  )
}
