import { useMemo, useState } from 'react'
import { selectActiveAgents, type AgentListInput } from '../agents/agent-list-rows'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

// Counts proven since this moment come from this launch's reads, which end a computer's first try.
const HOME_LAUNCHED_AT = Date.now()

/**
 * Feed's Active rows, and whether a computer's first try since launch is still out. Once that try is over
 * (a retry, a drop, a refused read, a read that landed), it stays over for the launch, so a computer that
 * keeps retrying never reopens Active's placeholders. Rows kept from its last connection count as landed.
 * Once any computer's read has landed this launch, Active settles: a computer still on its first dial
 * (a sleeping laptop over Relay can take the full dial timeout) adds its rows when they arrive instead
 * of holding everyone else's behind placeholders.
 */
export function useHomeActiveAgents(
  agentList: AgentListInput,
  autoConnectHostIds: readonly string[],
  hostAttempts: Readonly<Record<string, number>>,
  unreachableHosts: ReadonlySet<string>
): { activeAgents: ReturnType<typeof selectActiveAgents>; activePending: boolean } {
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
  const anyLanded = hosts.some((host) => {
    const info = worktreeInfo[host.id]
    return info?.agents !== undefined || (info?.countsProvenAt ?? 0) >= HOME_LAUNCHED_AT
  })
  const activePending =
    !anyLanded &&
    hosts.some(
      (host) =>
        !overHosts.has(host.id) &&
        !firstTryOver(host.id) &&
        worktreeInfo[host.id]?.lastSeenAgents === undefined
    )
  return { activeAgents, activePending }
}
