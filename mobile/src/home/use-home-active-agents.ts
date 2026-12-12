import { useMemo, useState } from 'react'
import {
  selectActiveAgents,
  storedActiveCount,
  type AgentListInput
} from '../agents/agent-list-rows'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

// Counts read before this moment come from an earlier launch's store; only those keep Active's room.
const HOME_LAUNCHED_AT = Date.now()

/**
 * Feed's Active rows, and the room Active keeps on a cold launch for the rows a computer will likely bring
 * from its first connect since launch. Once that first try is over (a retry, a drop, a refused read, a
 * read that landed), the computer's room is gone for the rest of the launch, so a computer that keeps
 * retrying never opens and closes blank rows.
 */
export function useHomeActiveAgents(
  agentList: AgentListInput,
  autoConnectHostIds: readonly string[],
  hostAttempts: Readonly<Record<string, number>>,
  unreachableHosts: ReadonlySet<string>
): { activeAgents: ReturnType<typeof selectActiveAgents>; activeRowsExpected: number } {
  const { hostStates, hosts, worktreeInfo } = agentList
  const activeAgents = useMemo(
    () => selectActiveAgents(agentList, (hostId) => !unreachableHosts.has(hostId)),
    [agentList, unreachableHosts]
  )
  const firstTryOver = (hostId: string): boolean => {
    const state = resolveHomeHostConnectionState(hostId, hostStates[hostId], autoConnectHostIds)
    const info = worktreeInfo[hostId]
    return (
      unreachableHosts.has(hostId) ||
      (hostAttempts[hostId] ?? 0) > 0 ||
      !(state === 'connecting' || state === 'handshaking' || state === 'connected') ||
      info?.catalogUnavailable === true ||
      info?.agents !== undefined ||
      (info?.countsProvenAt ?? 0) >= HOME_LAUNCHED_AT
    )
  }
  // Latched for the launch: a retry reports "connecting" again, which must not reopen the room.
  const [overHosts, setOverHosts] = useState<ReadonlySet<string>>(() => new Set())
  const newlyOver = hosts.filter((host) => !overHosts.has(host.id) && firstTryOver(host.id))
  if (newlyOver.length > 0) {
    setOverHosts(new Set([...overHosts, ...newlyOver.map((host) => host.id)]))
  }
  const activeRowsExpected = storedActiveCount(
    agentList,
    (hostId) => !overHosts.has(hostId) && !firstTryOver(hostId),
    HOME_LAUNCHED_AT
  )
  return { activeAgents, activeRowsExpected }
}
