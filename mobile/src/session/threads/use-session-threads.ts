import { useEffect, useMemo, useState } from 'react'
import {
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  isThreadPlaceSection
} from '../../agents/agent-list-model'
import type { AgentListRow } from '../../agents/agent-list-rows'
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
import { homeAgentEntries } from '../../worktree/catalog/home-worktree-info'

const BY_STATUS = { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'status' } as const
const NO_THREADS: readonly AgentListRow[] = []
// The chat itself loads first.
const FIRST_READ_DELAY_MS = 1000

/**
 * This computer's threads while a session shows: those that wait on the user first, then failed, working,
 * done. Read as the host list is, since on a phone no host list is up to keep it current. Only what runs on
 * the computer itself: those on its WSL and servers are on Home.
 */
export function useSessionThreads(hostId: string): {
  threads: readonly AgentListRow[]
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
  const live = state === 'connected' && dataUpdatedAt >= (client?.getLastConnectedAt() ?? 0)
  const threads = useMemo(() => {
    const worktrees = data?.worktrees.filter((row) => !row.isArchived && !row.idleCompanion)
    if (!worktrees) {
      return NO_THREADS
    }
    const agents = homeAgentEntries(worktrees)
    const { sections } = buildAgentList(
      {
        hosts: [{ id: hostId }],
        hostStates: { [hostId]: live ? state : 'reconnecting' },
        worktreeInfo: {
          [hostId]: { hostId, totalWorktrees: worktrees.length, activeCount: 0, agents }
        },
        now
      },
      { view: BY_STATUS, hostFilter: null, query: '' }
    )
    return sections.flatMap((section) => (isThreadPlaceSection(section) ? [] : section.rows))
  }, [data, hostId, live, now, state])
  return { threads, readAt: live && data ? dataUpdatedAt : null, failed: isError }
}
