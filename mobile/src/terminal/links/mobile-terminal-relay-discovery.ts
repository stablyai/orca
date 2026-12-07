import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { DEADLINE_EXCEEDED, raceWithDeadline } from './mobile-terminal-focus-transport'
import type { MobileTerminalRelayedHostCandidate } from './mobile-terminal-link-target'

export type PendingRelayRead = {
  pairedHostId: string
  promise: Promise<readonly MobileTerminalRelayedHostCandidate[] | null>
}

/** Bounds initial relay discovery to half the remaining budget while retaining pending/failed read state. */
export async function collectRelayedHostCandidates(args: {
  relayClients: readonly {
    hostId: string
    readAll: () => Promise<readonly MobileRelayHost[] | null>
  }[]
  deadline?: number
}): Promise<{
  relayedHosts: MobileTerminalRelayedHostCandidate[]
  pendingRelayReads: PendingRelayRead[]
  failedRelayReadCount: number
}> {
  const relayedHosts: MobileTerminalRelayedHostCandidate[] = []
  const pendingRelayReads: PendingRelayRead[] = []
  let failedRelayReadCount = 0
  if (args.relayClients.length === 0) {
    return { relayedHosts, pendingRelayReads, failedRelayReadCount }
  }
  const remainingMs =
    args.deadline !== undefined ? args.deadline - Date.now() : Number.POSITIVE_INFINITY
  if (remainingMs <= 0) {
    return { relayedHosts, pendingRelayReads, failedRelayReadCount: args.relayClients.length }
  }
  // Bound relay discovery within half the remaining request budget so a slow relay cannot starve direct routes.
  const relayDeadline =
    args.deadline !== undefined
      ? Math.min(args.deadline, Date.now() + Math.max(1, Math.floor(remainingMs / 2)))
      : undefined
  await Promise.all(
    args.relayClients.map(async ({ hostId, readAll }) => {
      const candidatePromise = readAll()
        .then((hosts) =>
          hosts
            ? hosts.map((host) => ({
                pairedHostId: hostId,
                executionHost: host.hostId,
                name: host.label,
                installationId: host.installationId ?? null,
                relay: host.relay
              }))
            : null
        )
        .catch(() => null)
      const result =
        relayDeadline !== undefined
          ? await raceWithDeadline(candidatePromise, relayDeadline)
          : await candidatePromise
      if (result === DEADLINE_EXCEEDED) {
        pendingRelayReads.push({ pairedHostId: hostId, promise: candidatePromise })
        return
      }
      if (result === null) {
        failedRelayReadCount += 1
        return
      }
      relayedHosts.push(...result)
    })
  )
  return { relayedHosts, pendingRelayReads, failedRelayReadCount }
}

/** Incrementally awaits pending relay reads up to `deadline` until `canStopWaiting` is satisfied or time expires. */
export async function awaitPendingRelayReadsUntil(args: {
  pendingRelayReads: readonly PendingRelayRead[]
  relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
  failedRelayReadCount: number
  deadline: number
  isCurrent: () => boolean
  canStopWaiting: (state: {
    relayedHosts: readonly MobileTerminalRelayedHostCandidate[]
    pendingCount: number
    failedCount: number
  }) => boolean
}): Promise<{
  relayedHosts: MobileTerminalRelayedHostCandidate[]
  pendingRelayReads: PendingRelayRead[]
  failedRelayReadCount: number
}> {
  const relayedHosts = [...args.relayedHosts]
  let failedRelayReadCount = args.failedRelayReadCount
  const remaining = new Set(args.pendingRelayReads)
  const wrapped = new Map<
    PendingRelayRead,
    Promise<{ entry: PendingRelayRead; hosts: readonly MobileTerminalRelayedHostCandidate[] | null }>
  >()
  for (const entry of remaining) {
    wrapped.set(
      entry,
      entry.promise.then(
        (hosts) => ({ entry, hosts }),
        () => ({ entry, hosts: null })
      )
    )
  }
  while (remaining.size > 0 && args.isCurrent() && Date.now() < args.deadline) {
    if (
      args.canStopWaiting({
        relayedHosts,
        pendingCount: remaining.size,
        failedCount: failedRelayReadCount
      })
    ) {
      break
    }
    const settled = await raceWithDeadline(Promise.race(wrapped.values()), args.deadline)
    if (settled === DEADLINE_EXCEEDED) {
      break
    }
    remaining.delete(settled.entry)
    wrapped.delete(settled.entry)
    if (settled.hosts === null) {
      failedRelayReadCount += 1
    } else {
      relayedHosts.push(...settled.hosts)
    }
  }
  return { relayedHosts, pendingRelayReads: [...remaining], failedRelayReadCount }
}
