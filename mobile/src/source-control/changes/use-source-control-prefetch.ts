import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isWslUncPath } from '../../../../src/shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../../../src/shared/worktree/id'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { prefetchHostQuery } from '../../query/host-query'
import { isSyntheticWorkspaceRoute } from '../../session/synthetic-workspace-route'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { sharedBaseRefReads } from '../branches/branch-base-queries'
import { resolveMobileBranchBaseRefs } from '../branches/mobile-branch-base-ref'
import { gitStatusQuery } from './mobile-git-status-query'

/** Reads what Source control opens on while the panel that leads there is up. `client` is null while it can't be asked. */
export function useSourceControlPrefetch(
  hostId: string,
  client: RpcClient | null,
  worktreeId: string
): void {
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  useEffect(() => {
    // Only the opened screen's own read may start a stopped WSL distro, so none is left out for it to join.
    const wsl = isWslUncPath(splitWorktreeId(worktreeId)?.worktreePath ?? '')
    if (!client || isSyntheticWorkspaceRoute(worktreeId) || wsl) {
      return
    }
    const host = { hostId, client }
    const target = { exec, worktree: worktreeId }
    void prefetchHostQuery(queryClient, gitStatusQuery, host, target, {})
      .then(() => {
        const bases = sharedBaseRefReads(queryClient, host, target)
        return bases ? resolveMobileBranchBaseRefs(bases) : null
      })
      // The opened screen reads again and says what failed.
      .catch(() => {})
  }, [client, exec, hostId, queryClient, worktreeId])
}
