import { useEffect, useMemo, useRef, useState } from 'react'
import { selectActiveAgents, type AgentListInput } from '../agents/agent-list-rows'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

// Counts proven since this moment come from this launch's reads, which end a computer's first try.
const HOME_LAUNCHED_AT = Date.now()
// Bound how long a dialing host (e.g. an offline laptop over Relay) can hold Active's placeholders.
const DIALING_SETTLE_CAP_MS = 5_000

/**
 * Feed's Active rows, and whether a computer's first try since launch is still out. Once that try is over
 * (a retry, a drop, a refused read, a read that landed, or a dialing host past its soft-settle cap), it
 * stays over for the launch, so a computer that keeps retrying never reopens Active's placeholders. Rows
 * kept from its last connection count as landed.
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
  const pendingDialingKey = hosts
    .filter((host) => {
      if (
        overHosts.has(host.id) ||
        firstTryOver(host.id) ||
        worktreeInfo[host.id]?.lastSeenAgents !== undefined
      ) {
        return false
      }
      const state = resolveHomeHostConnectionState(host.id, hostStates[host.id], autoConnectHostIds)
      return state === 'connecting' || state === 'handshaking'
    })
    .map((host) => host.id)
    .sort()
    .join('\n')

  const dialingStartedAtRef = useRef(new Map<string, number>())
  useEffect(() => {
    const startedByHost = dialingStartedAtRef.current
    const activeIds = pendingDialingKey ? pendingDialingKey.split('\n') : []
    const activeSet = new Set(activeIds)
    for (const hostId of startedByHost.keys()) {
      if (!activeSet.has(hostId)) {
        startedByHost.delete(hostId)
      }
    }
    if (activeIds.length === 0) {
      return undefined
    }
    const now = Date.now()
    const entries = activeIds.map((hostId) => {
      let startedAt = startedByHost.get(hostId)
      if (startedAt === undefined) {
        startedAt = now
        startedByHost.set(hostId, startedAt)
      }
      return [hostId, startedAt] as const
    })
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (cancelled) {
        return
      }
      const currentTime = Date.now()
      let earliestRemaining = Number.POSITIVE_INFINITY
      for (const [, startedAt] of entries) {
        earliestRemaining = Math.min(
          earliestRemaining,
          startedAt + DIALING_SETTLE_CAP_MS - currentTime
        )
      }
      timer = setTimeout(
        () => {
          if (cancelled) {
            return
          }
          const firedAt = Date.now()
          const expired: string[] = []
          for (const [hostId, startedAt] of entries) {
            if (firedAt - startedAt >= DIALING_SETTLE_CAP_MS) {
              expired.push(hostId)
              startedByHost.delete(hostId)
            }
          }
          if (expired.length === 0) {
            schedule()
            return
          }
          setOverHosts((previous) => {
            const next = new Set(previous)
            let added = false
            for (const hostId of expired) {
              if (!next.has(hostId)) {
                next.add(hostId)
                added = true
              }
            }
            return added ? next : previous
          })
        },
        Math.min(DIALING_SETTLE_CAP_MS, Math.max(0, earliestRemaining))
      )
    }
    schedule()
    return () => {
      cancelled = true
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }, [pendingDialingKey])

  const activePending = hosts.some(
    (host) =>
      !overHosts.has(host.id) &&
      !firstTryOver(host.id) &&
      worktreeInfo[host.id]?.lastSeenAgents === undefined
  )
  return { activeAgents, activePending }
}
