import { useCallback, useEffect, useMemo, useState } from 'react'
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
import {
  admitWorktreeCatalogResponse,
  WORKTREE_PS_FULL_LIMIT,
  type WorktreeCatalogSnapshot
} from '../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { MobileAiVaultProjectSetup } from './agent-history-scope-paths'
import { agentHistoryProjectSetupsRead } from './mobile-agent-history-operations'

const EMPTY_PROJECT_SETUPS: readonly MobileAiVaultProjectSetup[] = []

type FetchedWorkspaceContext = {
  scopeKey: string
  rows: Worktree[] | null
  loaded: boolean
  projectSetups: readonly MobileAiVaultProjectSetup[]
}

function emptyWorkspaceContext(scopeKey: string): FetchedWorkspaceContext {
  return { scopeKey, rows: null, loaded: false, projectSetups: EMPTY_PROJECT_SETUPS }
}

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
  // Latch a fresh cached catalog for this panel mount so re-renders after 60s do not flash empty, while revalidating on reconnect.
  const scopeKey = `${hostId ?? ''}\0${executionHost ?? ''}\0${worktreeId ?? ''}`
  const connectedAt = connState === 'connected' ? (client?.getLastConnectedAt() ?? null) : null
  const [seeded, setSeeded] = useState(() => ({
    scopeKey,
    connectedAt,
    rows: freshWorktrees(queryClient, hostId, executionHost, worktreeId)
  }))
  const [fetched, setFetched] = useState(() => emptyWorkspaceContext(scopeKey))
  const [reloadCount, setReloadCount] = useState(0)
  if (seeded.scopeKey !== scopeKey) {
    setSeeded({
      scopeKey,
      connectedAt,
      rows: freshWorktrees(queryClient, hostId, executionHost, worktreeId)
    })
    setFetched(emptyWorkspaceContext(scopeKey))
  }
  const cachedWorktrees = seeded.scopeKey === scopeKey ? seeded.rows : undefined
  const scopedContext = fetched.scopeKey === scopeKey ? fetched : null
  const hasCachedWorktrees = cachedWorktrees !== undefined
  const seededConnectedAt = seeded.scopeKey === scopeKey ? seeded.connectedAt : null
  const fetchedRows = scopedContext?.rows
  const worktrees = useMemo(
    () => fetchedRows ?? (cachedWorktrees ? [...cachedWorktrees] : []),
    [cachedWorktrees, fetchedRows]
  )
  const reloadWorkspaceContext = useCallback(() => {
    setFetched((cur) => (cur.scopeKey === scopeKey ? { ...cur, loaded: false } : cur))
    setReloadCount((count) => count + 1)
  }, [scopeKey])

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let cancelled = false
    const reconnected = seededConnectedAt !== client.getLastConnectedAt()
    const skipWorktreeRead = hasCachedWorktrees && !reconnected && reloadCount === 0
    void (async () => {
      try {
        const [worktreeReply, setupsReply] = await Promise.all([
          skipWorktreeRead
            ? null
            : worktreeCatalogRead
                .request(client, { limit: WORKTREE_PS_FULL_LIMIT })
                .catch(() => null),
          agentHistoryProjectSetupsRead.request(client).catch(() => null)
        ])
        if (cancelled) {
          return
        }
        const catalog = worktreeReply && worktreeCatalogRead.interpret(worktreeReply)
        const snapshot = catalog?.accepted && admitWorktreeCatalogResponse(catalog.value, null)
        const projectSetups = readProjectSetups(setupsReply)
        setFetched((cur) =>
          cur.scopeKey === scopeKey
            ? {
                scopeKey,
                rows: snapshot && snapshot.kind === 'full' ? snapshot.worktrees : cur.rows,
                projectSetups,
                loaded: true
              }
            : cur
        )
      } catch {
        // A failed refresh can still use the last catalog for this scope.
        if (!cancelled) {
          setFetched((cur) => (cur.scopeKey === scopeKey ? { ...cur, loaded: true } : cur))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, connState, scopeKey, hasCachedWorktrees, seededConnectedAt, reloadCount])

  return {
    worktrees,
    worktreesLoaded: scopedContext?.loaded ?? false,
    projectSetups: scopedContext?.projectSetups ?? EMPTY_PROJECT_SETUPS,
    reloadWorkspaceContext
  }
}
