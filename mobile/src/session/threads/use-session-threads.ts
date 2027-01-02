import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  isThreadPlaceSection
} from '../../agents/agent-list-model'
import { useMobileRegisteredAgentLabelsVersion } from '../../agents/use-mobile-tui-agent-label'
import { recomputeOn } from '../../hooks/recompute-on'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { useHomeWslAgents } from '../../home/use-home-wsl-agents'
import { useNow } from '../../hooks/use-now'
import {
  HOST_LIST_BACKSTOP_POLL_MS,
  HOST_LIST_TARGET,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { useRouteShown } from '../../navigation/route-shown'
import { useHostQuery } from '../../query/host-query'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { homeAgentEntries, type HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'

const BY_STATUS = { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'status' } as const
const NO_THREADS: readonly AgentListRow[] = []
const NO_HOSTS: readonly { hostId: string; client: RpcClient | null }[] = []
const NO_INFO: Readonly<Record<string, HostWorktreeInfo>> = {}
// The chat itself loads first.
const FIRST_READ_DELAY_MS = 1000

/**
 * This computer's threads while a session shows: those that wait on the user first, then failed, working,
 * done, with those on its WSL and servers among them. Read as the host list is, since on a phone no host list
 * is up to keep it current.
 */
export function useSessionThreads(hostId: string): {
  threads: readonly AgentListRow[]
  /** The WSL hosts and servers whose threads are among them. */
  servers: ReadonlySet<string>
  /** When they were read from the computer as it is now; null while they never were, or it is out of reach. */
  readAt: number | null
  /** The last read failed; another goes out by itself. */
  failed: boolean
} {
  const { client, state } = useHostClient(hostId)
  const shown = useRouteShown()
  const [reads, setReads] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReads(true), FIRST_READ_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  const { data, dataUpdatedAt, isError } = useHostQuery(
    hostWorktreeCatalogQuery,
    { hostId, client },
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    { enabled: reads, subscribed: shown, refetchInterval: HOST_LIST_BACKSTOP_POLL_MS }
  )
  const now = useNow(60_000, shown)
  // Rows from before the connection was last made are only what the agents were.
  const isLive = useCallback(
    (_hostId: string, readAt: number) =>
      state === 'connected' && readAt >= (client?.getLastConnectedAt() ?? 0),
    [client, state]
  )
  const live = isLive(hostId, dataUpdatedAt)
  const own = useMemo(() => {
    const worktrees = data?.worktrees.filter((row) => !row.isArchived && !row.idleCompanion)
    return worktrees
      ? {
          [hostId]: {
            hostId,
            totalWorktrees: worktrees.length,
            activeCount: 0,
            agents: homeAgentEntries(worktrees)
          }
        }
      : NO_INFO
  }, [data, hostId])
  const hosts = useMemo(() => (reads ? [{ hostId, client }] : NO_HOSTS), [client, hostId, reads])
  const hostStates = useMemo(
    () => ({ [hostId]: live ? state : ('reconnecting' as const) }),
    [hostId, live, state]
  )
  const worktreeInfo = useHomeWslAgents(hosts, isLive, shown, own, hostStates, false)
  const agentLabelsVersion = useMobileRegisteredAgentLabelsVersion()
  const threads = useMemo(
    () =>
      recomputeOn([agentLabelsVersion], () => {
        if (!worktreeInfo[hostId]) {
          return NO_THREADS
        }
        const { sections } = buildAgentList(
          { hosts: [{ id: hostId }], hostStates, worktreeInfo, now },
          { view: BY_STATUS, hostFilter: null, query: '' }
        )
        return sections.flatMap((section) => (isThreadPlaceSection(section) ? [] : section.rows))
      }),
    [agentLabelsVersion, hostId, hostStates, now, worktreeInfo]
  )
  const servers = useMemo(() => {
    const info = worktreeInfo[hostId]
    // An older computer names no thread hosts, only the threads.
    const named = [
      ...(info?.threadHosts ?? []),
      ...(info?.agents ?? []).map((entry) => entry.executionHost)
    ]
    return new Set(named.flatMap((host) => (host ? [host.id] : [])))
  }, [hostId, worktreeInfo])
  return { threads, servers, readAt: live && data ? dataUpdatedAt : null, failed: isError }
}
