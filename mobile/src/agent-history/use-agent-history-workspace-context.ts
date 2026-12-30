import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  // Latch a fresh cached catalog for this panel mount so re-renders after 60s do not flash empty, while revalidating on reconnect.
  const scopeKey = `${hostId ?? ''}\0${executionHost ?? ''}\0${worktreeId ?? ''}`
  const connectedAt = connState === 'connected' ? (client?.getLastConnectedAt() ?? null) : null
  const [seeded, setSeeded] = useState(() => ({
    scopeKey,
    connectedAt,
    rows: freshWorktrees(queryClient, hostId, executionHost, worktreeId)
  }))
  const [fetched, setFetched] = useState<{
    scopeKey: string
    rows: Worktree[] | null
    loaded: boolean
  }>({ scopeKey, rows: null, loaded: false })
  if (seeded.scopeKey !== scopeKey) {
    setSeeded({
      scopeKey,
      connectedAt,
      rows: freshWorktrees(queryClient, hostId, executionHost, worktreeId)
    })
    setFetched({ scopeKey, rows: null, loaded: false })
  }
  const cachedWorktrees = seeded.scopeKey === scopeKey ? seeded.rows : undefined
  const [projectSetups, setProjectSetups] =
    useState<readonly MobileAiVaultProjectSetup[]>(EMPTY_PROJECT_SETUPS)
  // Shared monotonic generation so an older reconnect read cannot overwrite a newer refreshWorktrees() result.
  const requestGenRef = useRef(0)
  const hasCachedWorktrees = cachedWorktrees !== undefined
  const seededConnectedAt = seeded.scopeKey === scopeKey ? seeded.connectedAt : null
  const fetchedRows = fetched.scopeKey === scopeKey ? fetched.rows : null
  const worktrees = useMemo(
    () => fetchedRows ?? (cachedWorktrees ? [...cachedWorktrees] : []),
    [cachedWorktrees, fetchedRows]
  )

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let cancelled = false
    const reconnected = seededConnectedAt !== client.getLastConnectedAt()
    const skipWorktreeRead = hasCachedWorktrees && !reconnected
    const reqGen = skipWorktreeRead ? null : ++requestGenRef.current
    void (async () => {
      try {
        const [worktreeReply, setupsReply] = await Promise.all([
          skipWorktreeRead ? null : worktreeCatalogRead.request(client, { limit: 10000 }),
          agentHistoryProjectSetupsRead.request(client).catch(() => null)
        ])
        if (cancelled) {
          return
        }
        setProjectSetups(readProjectSetups(setupsReply))
        if (worktreeReply && reqGen === requestGenRef.current) {
          const catalog = worktreeCatalogRead.interpret(worktreeReply)
          if (catalog.accepted) {
            // Why `?? []`: the member is salvaged, so an envelope the host answers without rows leaves it
            // absent, and `use-mobile-agent-history-state.ts:61` calls `.find` on it unguarded.
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows stay opaque in the reader because three screens project them differently; this panel reads only `path` off a row to seed `scopePaths`, and `matrix-aivault.history-screen-worktree.ps-1` records every partition of its own family rendering a list rather than a crash.
            setFetched({
              scopeKey,
              rows: (catalog.value.worktrees ?? []) as Worktree[],
              loaded: true
            })
          }
        }
      } catch {
        // Best-effort context: failed worktree list leaves scoped tabs scanning full history.
      } finally {
        // Wait for project setups on the cached path too so Project scope never scans before setups arrive.
        if (!cancelled && (skipWorktreeRead || reqGen === requestGenRef.current)) {
          setFetched((cur) => (cur.scopeKey === scopeKey ? { ...cur, loaded: true } : cur))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, connState, scopeKey, hasCachedWorktrees, seededConnectedAt])

  const refreshWorktrees = useCallback(async (): Promise<readonly Worktree[] | null> => {
    if (!client || connState !== 'connected') {
      return null
    }
    const reqGen = ++requestGenRef.current
    try {
      const worktreeReply = await worktreeCatalogRead.request(client, { limit: 10000 })
      if (reqGen !== requestGenRef.current) {
        return null
      }
      const catalog = worktreeCatalogRead.interpret(worktreeReply)
      if (!catalog.accepted) {
        return null
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches initial fetch projection.
      const rows = (catalog.value.worktrees ?? []) as Worktree[]
      setFetched((cur) => (cur.scopeKey === scopeKey ? { scopeKey, rows, loaded: true } : cur))
      return rows
    } catch {
      return null
    }
  }, [client, connState, scopeKey])

  return {
    worktrees,
    worktreesLoaded: fetched.scopeKey === scopeKey && fetched.loaded,
    projectSetups,
    refreshWorktrees
  }
}
