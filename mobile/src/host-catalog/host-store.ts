import type { MobileRelayEndpoint } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { HostProfileSchema } from './host-profile'
import type { HostCatalogEntry, HostProfile, StoredHostProfile } from './host-profile'

import { getNextHostNameFromHosts } from './host-names'
import { mergeHostNameIdentity, withPersonalName } from './host-name-identity'
import { noteHostEndpointReplaced } from '../host-descriptors/direct-pairing-installations'
import * as hostListLoads from './host-list-load-sharing'
import { loadHostListSnapshotData } from './host-list-snapshot-loader'
import { writeHostDeviceToken } from '../host-credentials/host-device-token-store'
import { pairingPublicationsSettled, trackPairingPublication } from './pairing-publication-fence'
import {
  deleteHostDeviceKey,
  evictHostDeviceKeyCache
} from '../host-credentials/host-device-key-store'
import { evictMobileRelayCredentialBundleCache } from '../host-credentials/mobile-relay-credential-bundle'
import {
  cancelPendingHostCredentialCleanup,
  recordHostCredentialCleanupIntent,
  retryPendingHostCredentialCleanups,
  scheduleHostCredentialCleanup
} from '../host-credentials/host-credential-cleanup'
import {
  removeMobileRelayHostRouting,
  removeMobileRelayHostRoutings,
  saveMobileRelayHostRouting
} from './mobile-relay-host-overlay-store'
import {
  getHostCredentialWriteRevision,
  markHostCredentialWrite
} from '../host-credentials/host-credential-write-revision'
import { createUnpairedHostCredentialDeletion } from '../pairing/unpaired-host-credential-deletion'
import { readStoredHostProfilesForMutation, toStoredHostProfile } from './host-metadata-store'
import {
  enqueueHostListMutation,
  hostListMutationsSettled,
  mutateStoredHosts
} from './host-list-mutation-queue'

async function commitDeviceToken(hostId: string, token: string): Promise<void> {
  markHostCredentialWrite(hostId)
  await writeHostDeviceToken(hostId, token)
  tokenCache.set(hostId, token)
  hostListLoads.dropSharedHostListLoad()
}

// Cache slow keychain reads per host; invalidate on save/remove.
const tokenCache = new Map<string, string>()

export const loadHosts = async (): Promise<HostProfile[]> => (await loadHostListSnapshot()).profiles
/** The last host list read this launch, or null before the first; for first-frame titles only. */
export const peekHosts = (): HostProfile[] | null =>
  hostListLoads.peekSettledHostList()?.profiles ?? null
export const loadHostCatalog = async (): Promise<HostCatalogEntry[]> =>
  (await loadHostListSnapshot()).catalog

// A write that completes mid-read (a pairing save lands metadata, token and relay routing in turn) makes the snapshot stale.
const MAX_STALE_HOST_LOAD_RETRIES = 4

async function loadHostListSnapshot(): Promise<hostListLoads.HostListSnapshot> {
  for (let retries = 0; ; retries++) {
    // Wait for full serialized mutations so loads cannot read half-written state.
    await pairingPublicationsSettled()
    await hostListMutationsSettled()
    const startedRevision = hostListLoads.getHostListLoadRevision()
    const snapshot = await hostListLoads.shareHostListLoad(() =>
      loadHostListSnapshotData({
        tokenCache,
        getRevision: hostListLoads.getHostListLoadRevision,
        deleteUnpairedHostCredentials,
        removeOrphanOverlayIfUnpaired
      })
    )
    const stale = startedRevision !== hostListLoads.getHostListLoadRevision()
    if (!stale || retries >= MAX_STALE_HOST_LOAD_RETRIES) {
      return snapshot
    }
  }
}

export async function resolvePairingHostIdentity(
  publicKeyB64: string,
  newHostId: string,
  openedBy?: string
): Promise<{ id: string; name: string }> {
  await hostListMutationsSettled()
  const hosts = await readStoredHostProfilesForMutation()
  // An entry keeps its origin: the same computer from another one gets its own.
  const match = hosts.find(
    (host) => host.publicKeyB64 === publicKeyB64 && host.openedBy === openedBy
  )
  return match
    ? { id: match.id, name: match.name }
    : { id: newHostId, name: getNextHostNameFromHosts(hosts) }
}

const deleteUnpairedHostCredentials = createUnpairedHostCredentialDeletion({
  waitForHostMutations: hostListMutationsSettled,
  hasStoredHost: async (hostId) =>
    (await readStoredHostProfilesForMutation()).some(({ id }) => id === hostId),
  onDeleted: (hostId) => {
    tokenCache.delete(hostId)
    evictHostDeviceKeyCache(hostId)
    evictMobileRelayCredentialBundleCache(hostId)
    hostListLoads.dropSharedHostListLoad()
  }
})

function scheduleUnpairedHostCredentialCleanup(hostId: string): Promise<void> {
  const writeRevision = getHostCredentialWriteRevision(hostId)
  return scheduleHostCredentialCleanup(hostId, (id) =>
    deleteUnpairedHostCredentials(id, writeRevision)
  )
}

function cancelCleanupForStoredHost(hostId: string): void {
  void enqueueHostListMutation(async () => {
    const hosts = await readStoredHostProfilesForMutation()
    if (hosts.some(({ id }) => id === hostId)) {
      // Register before later removals enqueue their intent, without blocking host loads on cleanup storage.
      void cancelPendingHostCredentialCleanup(hostId).catch(() => undefined)
    }
  }).catch(() => {})
}

async function cancelCleanupForDurablyStoredHosts(hostIds: Iterable<string>): Promise<void> {
  const targets = [...hostIds]
  return enqueueHostListMutation(async () => {
    const storedIds = new Set((await readStoredHostProfilesForMutation()).map(({ id }) => id))
    await Promise.all(
      targets
        .filter((hostId) => storedIds.has(hostId))
        .map((hostId) => cancelPendingHostCredentialCleanup(hostId).catch(() => undefined))
    )
  }).catch(() => undefined)
}

function removeOrphanOverlayIfUnpaired(hostId: string): Promise<void> {
  return enqueueHostListMutation(async () => {
    const hosts = await readStoredHostProfilesForMutation()
    if (!hosts.some(({ id }) => id === hostId)) {
      await removeMobileRelayHostRouting(hostId)
    }
  })
}

export class RelayRoutingHostRemovedError extends Error {}

// Persist learned relay routing only; pairing/Edit Host retain authority over host rows and tokens.
export async function setRelayRouting(hostId: string, relay: MobileRelayEndpoint): Promise<void> {
  const wrote = await enqueueHostListMutation(async () => {
    const hosts = await readStoredHostProfilesForMutation()
    if (!hosts.some(({ id }) => id === hostId)) {
      // Why: an in-flight relay learner must not resurrect a host the user removed.
      throw new RelayRoutingHostRemovedError('mobile relay host was removed')
    }
    return saveMobileRelayHostRouting(hostId, relay)
  })
  if (wrote) {
    hostListLoads.dropSharedHostListLoad()
  }
}

/** Pairing only (a census fences the importers): it creates or re-pairs the whole host. */
export const savePairedHost = (
  host: HostProfile,
  options?: { preserveDeviceKey?: boolean }
): Promise<void> => trackPairingPublication(() => publishPairedHost(host, options))

async function publishPairedHost(
  host: HostProfile,
  options?: { preserveDeviceKey?: boolean }
): Promise<void> {
  const validated = HostProfileSchema.parse(host)
  const stored = toStoredHostProfile(validated)
  const duplicateHostIds = new Set<string>()
  let updatedExistingHost = false
  let isPairedByCode = false
  let cleanupIntentRecordedBeforeMetadata = false
  let tokenCommittedBeforeMetadata = false
  try {
    await mutateStoredHosts(async (hosts) => {
      const index = hosts.findIndex((h) => h.id === stored.id)
      isPairedByCode =
        Boolean(stored.openedBy) &&
        hosts.some((h) => h.publicKeyB64 === stored.publicKeyB64 && !h.openedBy)
      if (isPairedByCode) {
        return hosts
      }
      const sameComputer = hosts.filter(
        ({ id, publicKeyB64 }) => id !== stored.id && publicKeyB64 === stored.publicKeyB64
      )
      for (const { id, openedBy } of sameComputer) {
        // One of another origin is a leftover now, whose removal also closes its connection.
        if (openedBy === stored.openedBy) {
          duplicateHostIds.add(id)
        }
      }
      let next: StoredHostProfile[]
      if (index !== -1) {
        updatedExistingHost = true
        // Deduplicate same-key rows only during authoritative save while preserving host identity.
        next = hosts
          .filter(({ id }) => !duplicateHostIds.has(id))
          .map((candidate) =>
            candidate.id === stored.id ? mergeHostNameIdentity(stored, candidate) : candidate
          )
      } else {
        next = [...hosts.filter(({ id }) => !duplicateHostIds.has(id)), stored]
      }
      if (sameComputer.length > 0) {
        if (index === -1) {
          // Persist cleanup intent before publishing credentials so process death cannot orphan early token writes.
          await recordHostCredentialCleanupIntent(stored.id)
          cleanupIntentRecordedBeforeMetadata = true
        }
        for (const duplicateHostId of duplicateHostIds) {
          await recordHostCredentialCleanupIntent(duplicateHostId)
        }
        // Keep the usable same-key row until replacement credentials are durable.
        await commitDeviceToken(stored.id, validated.deviceToken)
        tokenCommittedBeforeMetadata = true
      }
      return next
    })
  } catch (error) {
    await cancelCleanupForDurablyStoredHosts(duplicateHostIds)
    if (cleanupIntentRecordedBeforeMetadata) {
      try {
        await scheduleUnpairedHostCredentialCleanup(stored.id)
      } catch {
        // The write-ahead cleanup intent remains available for retry.
      }
    }
    throw error
  }
  if (isPairedByCode) {
    // It stays the person's own, whichever pairing is saved last.
    return scheduleUnpairedHostCredentialCleanup(stored.id).catch(() => undefined)
  }
  if (!tokenCommittedBeforeMetadata) {
    // Surface token-write failure in the catalog so recovery can retain the host.
    await commitDeviceToken(stored.id, validated.deviceToken)
  }
  if (!options?.preserveDeviceKey) {
    // A fresh bearer re-pair supersedes any earlier Ed25519 key stored for this host id.
    await deleteHostDeviceKey(stored.id).catch(() => undefined)
  }
  // Cancel cleanup only while this publication remains authoritative; later removal owns its own intent.
  cancelCleanupForStoredHost(stored.id)
  if (validated.relay) {
    await saveMobileRelayHostRouting(stored.id, validated.relay)
    hostListLoads.dropSharedHostListLoad()
  }
  const overlayRemovalIds = [...duplicateHostIds]
  if (!validated.relay && updatedExistingHost) {
    overlayRemovalIds.push(stored.id)
  }
  if (overlayRemovalIds.length > 0) {
    // Clear old routing when direct-only re-pairing reuses the host id.
    await removeMobileRelayHostRoutings(overlayRemovalIds)
    hostListLoads.dropSharedHostListLoad()
  }
  for (const duplicateHostId of duplicateHostIds) {
    try {
      await scheduleUnpairedHostCredentialCleanup(duplicateHostId)
    } catch {
      // Metadata is already deduplicated; orphan-token recovery is best-effort.
    }
  }
}

export async function removeHost(hostId: string): Promise<void> {
  let cleanupIntentRecorded = false
  try {
    await mutateStoredHosts(async (hosts) => {
      try {
        await recordHostCredentialCleanupIntent(hostId)
        cleanupIntentRecorded = true
      } catch {
        // Removal remains authoritative when cleanup intent storage is unavailable.
      }
      return hosts.filter((h) => h.id !== hostId)
    })
  } catch (error) {
    if (cleanupIntentRecorded) {
      await cancelCleanupForDurablyStoredHosts([hostId])
    }
    throw error
  }
  tokenCache.delete(hostId)
  evictHostDeviceKeyCache(hostId)
  evictMobileRelayCredentialBundleCache(hostId)
  try {
    await removeMobileRelayHostRouting(hostId)
    hostListLoads.dropSharedHostListLoad()
  } catch {
    // Base removal is authoritative; a retained overlay can't resurrect the host and is cleaned on a later retry.
  }
  // Await durable cleanup intent, not a potentially stalled keychain delete, so host removal stays responsive.
  try {
    await scheduleUnpairedHostCredentialCleanup(hostId)
  } catch {
    // Metadata is already committed; orphan-token recovery is best-effort.
  }
}

/** The paired list as last read, without waiting; null before the first read. */
export function peekHostCatalog(): HostCatalogEntry[] | null {
  return hostListLoads.peekSettledHostList()?.catalog ?? null
}

export async function retryPendingHostCredentialCleanup(): Promise<{
  clearedCount: number
  remainingIds: string[]
  storageUnreadable: boolean
}> {
  return retryPendingHostCredentialCleanups((hostId) =>
    deleteUnpairedHostCredentials(hostId, getHostCredentialWriteRevision(hostId))
  )
}

// Commit name/endpoint atomically; personalName:null clears the phone override in favor of the reported name.
export async function updateHostNameAndEndpoint(
  hostId: string,
  updates: { personalName?: string | null; endpoint?: string }
): Promise<void> {
  let endpointChanged = false
  await mutateStoredHosts((hosts) => {
    const index = hosts.findIndex((host) => host.id === hostId)
    if (index === -1) {
      throw new Error('Host not found')
    }
    const current = hosts[index]!
    let updated: StoredHostProfile
    if (updates.endpoint === undefined) {
      updated = current
    } else if (updates.endpoint !== current.endpoint) {
      endpointChanged = true
      // Pointing this host at a new address may reach another clone; wait for its own status.get.
      const { lastKnownInstallationId: _staleInstallationId, ...rest } = current
      updated = { ...rest, endpoint: updates.endpoint, directEndpointOrigin: 'manual' }
    } else {
      // A typed endpoint is the user's, even if it matches the saved one; the desktop never rewrites it.
      updated = { ...current, endpoint: updates.endpoint, directEndpointOrigin: 'manual' }
    }
    if (updates.personalName !== undefined) {
      updated = withPersonalName(updated, updates.personalName, hosts)
    }
    const next = hosts.slice()
    next[index] = updated
    return next
  })
  if (endpointChanged) {
    noteHostEndpointReplaced(hostId)
  }
}

/** Updates the in-memory token cache after post-auth token scrubbing. */
export function replaceCachedHostDeviceToken(hostId: string, token: string): void {
  tokenCache.set(hostId, token)
  hostListLoads.dropSharedHostListLoad()
}
