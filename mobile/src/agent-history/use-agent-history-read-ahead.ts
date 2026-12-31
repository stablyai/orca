import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { prefetchHostQuery } from '../query/host-query'
import { mobileStructuredSessionStatusFeed } from '../session/native-chat/agent-session/mobile-structured-session-status-feed'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { deriveMobileAiVaultScopePaths } from './agent-history-scope-paths'
import { freshWorktrees } from './use-agent-history-workspace-context'
import { agentHistoryQuery } from './use-mobile-agent-history-state'

/** Scans a workspace's history as its menu row is pressed, once the phone knows which folders that means. */
export function useAgentHistoryReadAhead(
  hostId: string,
  client: RpcClient | null,
  worktreeId: string
): () => void {
  const queryClient = useQueryClient()
  const executionHost = useWorkspaceExecutionHost()
  return useCallback(() => {
    const worktrees = freshWorktrees(queryClient, hostId, executionHost, worktreeId) ?? []
    const active = worktrees.find((worktree) => worktree.worktreeId === worktreeId)
    if (!client || !active) {
      return
    }
    const scan = {
      scopeFilterPaths: deriveMobileAiVaultScopePaths('workspace', active, worktrees),
      activeWorktreePath: active.path
    }
    const revision = () => mobileStructuredSessionStatusFeed(client).getAssociationRevision()
    void prefetchHostQuery(
      queryClient,
      agentHistoryQuery(scan, false, revision),
      { hostId, client },
      { exec: LOCAL_EXECUTION_HOST_ID, worktree: worktreeId },
      { scope: 'workspace' }
    )
  }, [client, executionHost, hostId, queryClient, worktreeId])
}
