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

function changed(): void {
  acceptedByHost = null
  for (const listener of listeners) {
    listener()
  }
}

/** The Orca installation a paired host last reported this launch; null before it answers. */
export function hostInstallationId(hostId: string): string | null {
  return pairingByHost.get(hostId)?.installationId ?? null
}

export function recordHostInstallation(
  hostId: string,
  installationId: string | null,
  runtimeId?: string
): void {
  if (!installationId) {
    if (pairingByHost.delete(hostId)) {
      changed()
    }
    return
  }
  const known = pairingByHost.get(hostId)
  if (known?.installationId === installationId && known.runtimeId === runtimeId) {
    return
  }
  pairingByHost.set(hostId, { installationId, runtimeId })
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
