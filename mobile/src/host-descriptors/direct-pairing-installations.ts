// The Orca installations this phone is paired with directly, from each host's own status on every
// connect. A page hides a desktop's relayed copy of one of these, and Home's agents do while Home reads
// the pairing live, so the phone uses one route per server. A pairing the host refused stops counting, so
// its relayed copy shows again.
import { useSyncExternalStore } from 'react'
import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import type { HostProfile } from '../host-catalog/host-profile'

export type DirectPairing = {
  installationId: string | null
  runtimeId?: string
  staleRuntimeIds?: ReadonlySet<string>
}

const MAX_STALE_RUNTIME_IDS_PER_HOST = 16
export const STALE_RUNTIME_TTL_MS = 2 * 60_000
const pairingByHost = new Map<string, DirectPairing>()
const refusedHosts = new Set<string>()
const offLanHosts = new Set<string>()
const relayRoutedHosts = new Set<string>()
const explicitHosts = new Set<string>()
const skipNextStaleOnHost = new Set<string>()
const staleRuntimeIdsByHost = new Map<string, Map<string, number>>()
const listeners = new Set<() => void>()
let staleExpiryTimer: ReturnType<typeof setTimeout> | null = null
// Rebuilt only after a change, so Home's lists keep their identity between changes.
let acceptedByHost: ReadonlyMap<string, DirectPairing> | null = null

function changed(): void {
  acceptedByHost = null
  for (const listener of listeners) {
    listener()
  }
}

function clearStaleExpiryTimer(): void {
  if (staleExpiryTimer !== null) {
    clearTimeout(staleExpiryTimer)
    staleExpiryTimer = null
  }
}

function pruneExpiredStaleRuntimeIds(now = Date.now(), notify = true): boolean {
  let pruned = false
  let nextExpiry = Infinity
  for (const [hostId, stale] of staleRuntimeIdsByHost) {
    for (const [runtimeId, expiresAt] of stale) {
      if (expiresAt <= now) {
        stale.delete(runtimeId)
        pruned = true
      } else if (expiresAt < nextExpiry) {
        nextExpiry = expiresAt
      }
    }
    if (stale.size === 0) {
      staleRuntimeIdsByHost.delete(hostId)
    }
  }
  if (pruned || staleExpiryTimer === null) {
    clearStaleExpiryTimer()
    if (Number.isFinite(nextExpiry)) {
      staleExpiryTimer = setTimeout(
        () => {
          staleExpiryTimer = null
          pruneExpiredStaleRuntimeIds()
        },
        Math.max(1, nextExpiry - now)
      )
    }
  }
  if (pruned && notify) {
    changed()
  }
  return pruned
}

function clearHostStale(hostId: string): boolean {
  const removed = staleRuntimeIdsByHost.delete(hostId)
  if (removed && staleRuntimeIdsByHost.size === 0) {
    clearStaleExpiryTimer()
  }
  return removed
}

export function seedHostInstallations(
  hosts: readonly Pick<HostProfile, 'id' | 'lastKnownInstallationId' | 'endpoint' | 'relay'>[]
): void {
  let dirty = false
  for (const host of hosts) {
    if (host.relay !== undefined && !relayRoutedHosts.has(host.id)) {
      relayRoutedHosts.add(host.id)
      dirty = clearHostStale(host.id) || dirty
    }
    if (
      (host.relay !== undefined || isTailscaleEndpoint(host.endpoint)) &&
      !offLanHosts.has(host.id)
    ) {
      offLanHosts.add(host.id)
      dirty = true
    }
    if (
      host.lastKnownInstallationId &&
      !explicitHosts.has(host.id) &&
      !pairingByHost.has(host.id) &&
      !refusedHosts.has(host.id)
    ) {
      pairingByHost.set(host.id, { installationId: host.lastKnownInstallationId })
      dirty = true
    }
  }
  if (dirty) {
    changed()
  }
}

export function recordHostInstallation(
  hostId: string,
  installationId: string | null,
  runtimeId?: string,
  options?: { endpointReplacement?: boolean }
): void {
  explicitHosts.add(hostId)
  const skippedNextStale = skipNextStaleOnHost.delete(hostId)
  const endpointChanged = Boolean(options?.endpointReplacement) || skippedNextStale
  if (!installationId && !runtimeId) {
    const hadStale = clearHostStale(hostId)
    if (pairingByHost.delete(hostId) || hadStale) {
      changed()
    }
    return
  }
  const known = pairingByHost.get(hostId)
  if (known?.installationId === installationId && known.runtimeId === runtimeId) {
    if (endpointChanged && clearHostStale(hostId)) {
      changed()
    }
    return
  }
  if (
    !installationId ||
    endpointChanged ||
    known?.installationId !== installationId ||
    relayRoutedHosts.has(hostId)
  ) {
    clearHostStale(hostId)
  } else if (known.runtimeId !== undefined && runtimeId !== undefined) {
    const now = Date.now()
    const stale = staleRuntimeIdsByHost.get(hostId) ?? new Map<string, number>()
    stale.delete(known.runtimeId)
    stale.set(known.runtimeId, now + STALE_RUNTIME_TTL_MS)
    stale.delete(runtimeId)
    if (stale.size > MAX_STALE_RUNTIME_IDS_PER_HOST) {
      stale.delete(stale.keys().next().value!)
    }
    staleRuntimeIdsByHost.set(hostId, stale)
    pruneExpiredStaleRuntimeIds(now, false)
  }
  pairingByHost.set(hostId, { installationId, runtimeId })
  changed()
}

export function noteHostEndpointReplaced(hostId: string): void {
  explicitHosts.add(hostId)
  skipNextStaleOnHost.add(hostId)
  const known = pairingByHost.delete(hostId)
  if (clearHostStale(hostId) || known) {
    changed()
  }
}

/** Drop in-place restart history after a host-followed address change without clearing live identity. */
export function clearHostStaleRuntimeIds(hostId: string): void {
  skipNextStaleOnHost.add(hostId)
  if (clearHostStale(hostId)) {
    changed()
  }
}

export function setHostUsesRelay(hostId: string, usesRelay: boolean): void {
  if (relayRoutedHosts.has(hostId) === usesRelay) {
    return
  }
  if (usesRelay) {
    relayRoutedHosts.add(hostId)
    if (clearHostStale(hostId)) {
      changed()
    }
  } else {
    relayRoutedHosts.delete(hostId)
  }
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
    changed()
  }
}

export function forgetHostInstallation(hostId: string): void {
  const known = pairingByHost.delete(hostId)
  const refused = refusedHosts.delete(hostId)
  const hadStale = clearHostStale(hostId)
  explicitHosts.delete(hostId)
  skipNextStaleOnHost.delete(hostId)
  relayRoutedHosts.delete(hostId)
  offLanHosts.delete(hostId)
  if (known || refused || hadStale) {
    changed()
  }
}

function acceptedPairings(): ReadonlyMap<string, DirectPairing> {
  if (staleRuntimeIdsByHost.size > 0 && pruneExpiredStaleRuntimeIds(Date.now(), false)) {
    acceptedByHost = null
    if (listeners.size > 0) {
      queueMicrotask(changed)
    }
  }
  acceptedByHost ??= new Map(
    [...pairingByHost]
      .filter(([hostId]) => !refusedHosts.has(hostId))
      .map(([hostId, pairing]) => {
        const stale = staleRuntimeIdsByHost.get(hostId)
        return [
          hostId,
          stale && stale.size > 0 ? { ...pairing, staleRuntimeIds: new Set(stale.keys()) } : pairing
        ]
      })
  )
  return acceptedByHost
}

export function readDirectPairingInstallations(): ReadonlyMap<string, DirectPairing> {
  return acceptedPairings()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function subscribeDirectPairingInstallations(listener: () => void): () => void {
  return subscribe(listener)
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
        !installationId || (viaOffLan && !offLanHosts.has(hostId)) ? [] : [installationId]
      )
    )
  ]
}

/** Direct pairing identities (including runtimeId and staleRuntimeIds) reachable at least as far as `viaHostId`. */
export function directPairingIdentities(viaHostId: string | null): {
  installationId: string
  runtimeId?: string
  staleRuntimeIds?: string[]
}[] {
  const viaOffLan = viaHostId !== null && offLanHosts.has(viaHostId)
  return [...acceptedPairings()].flatMap(([hostId, pairing]) => {
    if (!pairing.installationId || (viaOffLan && !offLanHosts.has(hostId))) {
      return []
    }
    return [
      {
        installationId: pairing.installationId,
        ...(pairing.runtimeId !== undefined ? { runtimeId: pairing.runtimeId } : {}),
        ...(pairing.staleRuntimeIds && pairing.staleRuntimeIds.size > 0
          ? { staleRuntimeIds: [...pairing.staleRuntimeIds].toSorted() }
          : {})
      }
    ]
  })
}
