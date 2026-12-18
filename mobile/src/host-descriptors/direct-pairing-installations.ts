// The Orca installations this phone is paired with directly, from each host's own status on every
// connect. A page hides a desktop's relayed copy of one of these, and Home's agents do while Home reads
// the pairing live, so the phone uses one route per server. A pairing the host refused stops counting, so
// its relayed copy shows again.
import { useSyncExternalStore } from 'react'

/** A directly paired host's store, and the process serving it when the host names one. */
export type DirectPairing = { installationId: string; runtimeId?: string }

const pairingByHost = new Map<string, DirectPairing>()
const refusedHosts = new Set<string>()
const offLanHosts = new Set<string>()
const listeners = new Set<() => void>()
// Rebuilt only after a change, so Home's lists keep their identity between changes.
let acceptedByHost: ReadonlyMap<string, DirectPairing> | null = null
/** Process ids each direct pairing replaced in place: relayed copies still naming them are stale (#71906).
 *  Per host entry, so only that connection's live list justifies hiding them, not another clone's. */
const staleRuntimeIdsByHost = new Map<string, Set<string>>()

function changed(): void {
  acceptedByHost = null
  for (const listener of listeners) {
    listener()
  }
}

/**
 * @param endpointReplacement When true, this host entry is pointing at a different live
 *   endpoint (explicit re-pair / clone). Do not mark the previous runtimeId stale — that
 *   process may still be alive and relayed (#63444). In-place restarts omit this and mark
 *   the previous id stale so Home can hide the outdated relay (#71906).
 */
export function recordHostInstallation(
  hostId: string,
  installationId: string | null,
  runtimeId?: string,
  options?: { endpointReplacement?: boolean }
): void {
  if (!installationId) {
    const hadStale = staleRuntimeIdsByHost.delete(hostId)
    if (pairingByHost.delete(hostId) || hadStale) {
      changed()
    }
    return
  }
  const known = pairingByHost.get(hostId)
  if (known?.installationId === installationId && known.runtimeId === runtimeId) {
    // Re-pair can report the same runtime after a prior restart marked an older id stale.
    if (options?.endpointReplacement && staleRuntimeIdsByHost.delete(hostId)) {
      changed()
    }
    return
  }
  if (options?.endpointReplacement || known?.installationId !== installationId) {
    // Drop restart history for this entry: a prior in-place restart must not hide another
    // live clone after the phone points this host entry at a different endpoint (#63444).
    staleRuntimeIdsByHost.delete(hostId)
  } else if (known.runtimeId !== undefined && runtimeId !== undefined) {
    // In-place reconnect with a new process id: the previous id on any relayed copy is stale.
    const stale = staleRuntimeIdsByHost.get(hostId) ?? new Set()
    stale.add(known.runtimeId)
    stale.delete(runtimeId)
    staleRuntimeIdsByHost.set(hostId, stale)
  }
  pairingByHost.set(hostId, { installationId, runtimeId })
  changed()
}

/** True when a relayed host still names a process id that this direct host entry has replaced. */
export function isStaleRelayedRuntimeId(
  directHostId: string,
  runtimeId: string | undefined
): boolean {
  return (
    runtimeId !== undefined && (staleRuntimeIdsByHost.get(directHostId)?.has(runtimeId) ?? false)
  )
}

/** Test helper: clear pairing and stale-runtime state between cases. */
export function resetDirectPairingInstallationsForTests(): void {
  pairingByHost.clear()
  refusedHosts.clear()
  offLanHosts.clear()
  staleRuntimeIdsByHost.clear()
  changed()
}

export function setHostPairingRefused(hostId: string, refused: boolean): void {
  if (refusedHosts.has(hostId) !== refused) {
    if (refused) {
      refusedHosts.add(hostId)
    } else {
      refusedHosts.delete(hostId)
    }
    changed()
  }
}

/** Whether the host's pairing reaches it off its own network: through Orca Relay or Tailscale. */
export function setHostReachesOffLan(hostId: string, reaches: boolean): void {
  if (offLanHosts.has(hostId) !== reaches) {
    if (reaches) {
      offLanHosts.add(hostId)
    } else {
      offLanHosts.delete(hostId)
    }
  }
}

export function forgetHostInstallation(hostId: string): void {
  const known = pairingByHost.delete(hostId)
  const refused = refusedHosts.delete(hostId)
  offLanHosts.delete(hostId)
  staleRuntimeIdsByHost.delete(hostId)
  if (known || refused) {
    changed()
  }
}

function acceptedPairings(): ReadonlyMap<string, DirectPairing> {
  acceptedByHost ??= new Map([...pairingByHost].filter(([hostId]) => !refusedHosts.has(hostId)))
  return acceptedByHost
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Each directly paired host's installation, less pairings the host refused; re-read as they change. */
export function useDirectPairingInstallations(): ReadonlyMap<string, DirectPairing> {
  return useSyncExternalStore(subscribe, acceptedPairings, acceptedPairings)
}

/** Direct pairings that reach their server at least as far as `viaHostId` (the relaying desktop)
 *  does: a LAN-only pairing never hides a copy the desktop relays off the LAN. */
export function directPairingInstallationIds(viaHostId: string | null): string[] {
  const viaOffLan = viaHostId !== null && offLanHosts.has(viaHostId)
  return [
    ...new Set(
      [...acceptedPairings()].flatMap(([hostId, { installationId }]) =>
        viaOffLan && !offLanHosts.has(hostId) ? [] : [installationId]
      )
    )
  ]
}
