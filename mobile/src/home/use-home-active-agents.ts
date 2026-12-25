import { useEffect, useMemo, useState } from 'react'
import { selectActiveAgents, type AgentListInput } from '../agents/agent-list-rows'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'

// Counts proven since this moment come from this launch's reads, which end a computer's first try.
const HOME_LAUNCHED_AT = Date.now()
// How long, once a computer's read has landed, Active still waits on computers still dialing. Long
// enough for a computer dialing alongside it to answer, short of a Relay dial that is timing out.
export const HOME_ACTIVE_DIAL_GRACE_MS = 1_500

/** This computer has listed its agents this launch. */
function listed(info: HostWorktreeInfo | undefined): boolean {
  return info?.agents !== undefined || (info?.countsProvenAt ?? 0) >= HOME_LAUNCHED_AT
}

/** This computer's first read has answered this launch: listed, refused, or counted. */
function landed(info: HostWorktreeInfo | undefined): boolean {
  return info?.catalogUnavailable === true || listed(info)
}

/**
 * Feed's Active rows, and whether a computer's first try since launch is still out. Once that try is over
 * (a retry, a drop, a refused read, a read that landed), it stays over for the launch, so a computer that
 * keeps retrying never reopens Active's placeholders. Rows kept from its last connection count as landed.
 *
 * A connected computer always holds Active until its read lands, since that read is moments away. A
 * computer still dialing (a sleeping laptop over Relay can take the full dial timeout) holds it only
 * until HOME_ACTIVE_DIAL_GRACE_MS after the first computer's read lands; its rows join when they arrive.
 * With no read landed yet, dialing computers hold Active until their first try is over.
 * Once Active settles it stays settled for the mount, even if a computer it let go connects later.
 */
export function useHomeActiveAgents(
  agentList: AgentListInput,
  autoConnectHostIds: readonly string[],
  hostAttempts: Readonly<Record<string, number>>,
  unreachableHosts: ReadonlySet<string>,
  /** Until the catalog read lands, an empty host list says nothing, so Active can't settle on it. */
  hostCatalogLoaded: boolean,
  notConnectedHosts?: ReadonlySet<string>
): {
  activeAgents: ReturnType<typeof selectActiveAgents>
  activePending: boolean
  /** A computer still in reach has listed its agents, so having none waiting is known, not assumed. */
  activeKnown: boolean
} {
  const { hostStates, hosts, worktreeInfo } = agentList
  const activeAgents = useMemo(
    () =>
      selectActiveAgents(
        agentList,
        (hostId) => !unreachableHosts.has(hostId) && !(notConnectedHosts?.has(hostId) ?? false)
      ),
    [agentList, notConnectedHosts, unreachableHosts]
  )
  const stateOf = (hostId: string) =>
    resolveHomeHostConnectionState(hostId, hostStates[hostId], autoConnectHostIds)
  const firstTryOver = (hostId: string): boolean => {
    const state = stateOf(hostId)
    return (
      unreachableHosts.has(hostId) ||
      (notConnectedHosts?.has(hostId) ?? false) ||
      (hostAttempts[hostId] ?? 0) > 0 ||
      !(state === 'connecting' || state === 'handshaking' || state === 'connected') ||
      landed(worktreeInfo[hostId])
    )
  }
  // Latched for the launch: a retry reports "connecting" again, which must not reopen the room.
  const [overHosts, setOverHosts] = useState<ReadonlySet<string>>(() => new Set())
  const newlyOver = hosts.filter((host) => !overHosts.has(host.id) && firstTryOver(host.id))
  if (newlyOver.length > 0) {
    setOverHosts(new Set([...overHosts, ...newlyOver.map((host) => host.id)]))
  }
  // Latched too: unpairing the computer that landed must not reopen the room.
  const [anyLanded, setAnyLanded] = useState(false)
  if (!anyLanded && hosts.some((host) => landed(worktreeInfo[host.id]))) {
    setAnyLanded(true)
  }
  // The grace runs from the first landed read, which is always after launch.
  const [graceOver, setGraceOver] = useState(false)
  useEffect(() => {
    if (!anyLanded) {
      return
    }
    const timer = setTimeout(() => setGraceOver(true), HOME_ACTIVE_DIAL_GRACE_MS)
    return () => clearTimeout(timer)
  }, [anyLanded])
  const holding = hosts.some(
    (host) =>
      !overHosts.has(host.id) &&
      !firstTryOver(host.id) &&
      worktreeInfo[host.id]?.lastSeenAgents === undefined &&
      (stateOf(host.id) === 'connected' || !graceOver)
  )
  // Settled for the mount: a computer the grace let go that then connects must not reopen the room.
  const [settled, setSettled] = useState(false)
  if (hostCatalogLoaded && !holding && !settled) {
    setSettled(true)
  }
  const activeKnown = hosts.some(
    (host) =>
      !unreachableHosts.has(host.id) &&
      !(notConnectedHosts?.has(host.id) ?? false) &&
      listed(worktreeInfo[host.id])
  )
  return { activeAgents, activePending: holding && !settled, activeKnown }
}
