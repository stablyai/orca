import { useCallback } from 'react'
import {
  statUserOpenedPath,
  type UserOpenedPathStat
} from '@/lib/files/access/user-opened-local-path'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getFileExplorerOperationOwner,
  getFileExplorerOperationRoute,
  getFileExplorerOwnerUnresolvedMessage
} from '@/lib/files/explorer/file-explorer-operation-owner'

export function useFileExplorerStatPath(
  activeWorktreeId: string | null | undefined,
  worktreePath: string | null,
  hostId?: ExecutionHostId
): (path: string) => Promise<UserOpenedPathStat> {
  return useCallback(
    async (path: string) => {
      const operationOwner = getFileExplorerOperationOwner(activeWorktreeId, hostId)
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
    [activeWorktreeId, hostId, worktreePath]
  )
}
