import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { prefetchHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { fileDirectoryQuery } from './mobile-file-explorer-operations'

/** Reads what Files opens on while the panel that leads there is up. `client` is null while it can't be asked. */
export function useFilesReadAhead(
  hostId: string,
  client: RpcClient | null,
  worktreeId: string,
  /** Where the workspace is; unknown reads nothing, as listing a folder inside WSL starts its distro. */
  path: string | undefined
): void {
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const isReadable = path !== undefined && !isWslUncPath(path)
  useEffect(() => {
    if (client && isReadable) {
      const target = { exec, worktree: worktreeId }
      void prefetchHostQuery(queryClient, fileDirectoryQuery, { hostId, client }, target, {
        relativePath: ''
      })
    }
  }, [client, exec, hostId, isReadable, queryClient, worktreeId])
}
