import { useCallback } from 'react'
import {
  statUserOpenedPath,
  type UserOpenedPathStat
} from '@/lib/files/access/user-opened-local-path'
import {
  getFileExplorerOperationOwner,
  getFileExplorerOperationRoute,
  getFileExplorerOwnerUnresolvedMessage
} from '@/lib/files/explorer/file-explorer-operation-owner'

export function useFileExplorerStatPath(
  activeWorktreeId: string | null | undefined,
  worktreePath: string | null
): (path: string) => Promise<UserOpenedPathStat> {
  return useCallback(
    async (path: string) => {
      const operationOwner = getFileExplorerOperationOwner(activeWorktreeId)
      const route = getFileExplorerOperationRoute(operationOwner)
      if (!route) {
        throw new Error(getFileExplorerOwnerUnresolvedMessage())
      }
      return statUserOpenedPath(
        {
          target: route.target,
          worktreeId: activeWorktreeId,
          worktreePath,
          connectionId: route.connectionId
        },
        path
      )
    },
    [activeWorktreeId, worktreePath]
  )
}
