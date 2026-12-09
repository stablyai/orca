import { useEffect, useMemo, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  homeWorktreeCountsKey,
  hostWorktreeCatalogKey
} from '../host-screen/catalog/host-list-queries'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { findFreshHostQuery } from '../query/host-read-client'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { worktreeCatalogRead } from '../worktree/catalog/worktree-catalog-operations'
import type { WorktreeCatalogSnapshot } from '../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { MobileAiVaultProjectSetup } from './agent-history-scope-paths'
import { agentHistoryProjectSetupsRead } from './mobile-agent-history-operations'

const EMPTY_PROJECT_SETUPS: readonly MobileAiVaultProjectSetup[] = []

// Optional: an unreadable setups reply leaves Project on the active repo and must not cost the worktree list.
function readProjectSetups(reply: RpcResponse | null): readonly MobileAiVaultProjectSetup[] {
  try {
    const setups = reply && agentHistoryProjectSetupsRead.interpret(reply)
    return setups?.accepted ? setups.value.setups : EMPTY_PROJECT_SETUPS
  } catch {
    return EMPTY_PROJECT_SETUPS
  }
}

function freshWorktrees(
  queryClient: QueryClient,
  hostId: string | undefined,
  executionHost: string | undefined,
  worktreeId: string | undefined
): readonly Worktree[] | undefined {
  if (!hostId || executionHost) {
    return undefined
  }
  const rows =
    findFreshHostQuery<WorktreeCatalogSnapshot>(queryClient, hostWorktreeCatalogKey(hostId))
      .freshData?.worktrees ??
    findFreshHostQuery<{ catalog?: WorktreeCatalogSnapshot }>(
      queryClient,
      homeWorktreeCountsKey(hostId)
    ).freshData?.catalog?.worktrees
  return rows && rows.length > 0 && (!worktreeId || rows.some((r) => r.worktreeId === worktreeId))
    ? rows
    : undefined
}

/** The host's workspaces and project setups History scopes its rows by. */
export function useAgentHistoryWorkspaceContext(
  client: RpcClient | null,
  connState: ConnectionState,
  hostId?: string,
  worktreeId?: string
) {
  const queryClient = useQueryClient()
  const executionHost = useWorkspaceExecutionHost()
  // Latch a fresh cached catalog for this panel mount so re-renders after 60s do not flash empty or refetch worktree.ps.
  const scopeKey = `${hostId ?? ''}\0${executionHost ?? ''}\0${worktreeId ?? ''}`
  const [seeded, setSeeded] = useState(() => ({
    scopeKey,
    rows: freshWorktrees(queryClient, hostId, executionHost, worktreeId)
  }))
  if (seeded.scopeKey !== scopeKey) {
    setSeeded({ scopeKey, rows: freshWorktrees(queryClient, hostId, executionHost, worktreeId) })
  }
  const cachedWorktrees = seeded.scopeKey === scopeKey ? seeded.rows : undefined
  const [fetchedWorktrees, setFetchedWorktrees] = useState<Worktree[]>([])
  const [fetchedLoaded, setFetchedLoaded] = useState(false)
  const [projectSetups, setProjectSetups] =
    useState<readonly MobileAiVaultProjectSetup[]>(EMPTY_PROJECT_SETUPS)
  const hasCachedWorktrees = cachedWorktrees !== undefined
  const worktrees = useMemo(
    () => (cachedWorktrees ? [...cachedWorktrees] : fetchedWorktrees),
    [cachedWorktrees, fetchedWorktrees]
  )

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const [worktreeReply, setupsReply] = await Promise.all([
          hasCachedWorktrees ? null : worktreeCatalogRead.request(client, { limit: 10000 }),
          agentHistoryProjectSetupsRead.request(client).catch(() => null)
        ])
        if (cancelled) {
          return
        }
        setProjectSetups(readProjectSetups(setupsReply))
        if (worktreeReply) {
          const catalog = worktreeCatalogRead.interpret(worktreeReply)
          if (catalog.accepted) {
            // Why `?? []`: the member is salvaged, so an envelope the host answers without rows leaves it
            // absent, and `use-mobile-agent-history-state.ts:61` calls `.find` on it unguarded.
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows stay opaque in the reader because three screens project them differently; this panel reads only `path` off a row to seed `scopePaths`, and `matrix-aivault.history-screen-worktree.ps-1` records every partition of its own family rendering a list rather than a crash.
            setFetchedWorktrees((catalog.value.worktrees ?? []) as Worktree[])
          }
        }
      } catch {
        // Best-effort context: failed worktree list leaves scoped tabs scanning full history.
      } finally {
        if (!cancelled && !hasCachedWorktrees) {
          setFetchedLoaded(true)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, connState, hasCachedWorktrees])

  return {
    worktrees,
    worktreesLoaded: hasCachedWorktrees || fetchedLoaded,
    projectSetups
  }
}
