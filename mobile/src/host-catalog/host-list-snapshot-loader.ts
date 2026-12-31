import { Platform } from 'react-native'
import { readHostDeviceKey } from '../host-credentials/host-device-key-store'
import { readHostDeviceToken } from '../host-credentials/host-device-token-store'
import { readMobileRelayCredentialBundle } from '../host-credentials/mobile-relay-credential-bundle'
import { getHostCredentialWriteRevision } from '../host-credentials/host-credential-write-revision'
import { scheduleOrphanedMobileRelayCleanup } from '../transport/relay/mobile-relay-orphan-cleanup'
import { multiGetAsyncStorage } from '../storage/async-storage-batch'
import { seedHostInstallations } from '../host-descriptors/direct-pairing-installations'
import { joinHostCatalogCredentials } from './host-catalog-credential-join'
import type { HostListSnapshot } from './host-list-load-sharing'
import {
  parseStoredHostProfilesWithCompleteness,
  STORED_HOST_PROFILES_STORAGE_KEY,
  withoutOtherSignInsWithAuthority
} from './host-metadata-store'
import {
  MOBILE_RELAY_HOST_OVERLAY_STORAGE_KEY,
  parseMobileRelayHostOverlays,
  partitionMobileRelayHostRoutingState,
  waitForMobileRelayOverlayMutations
} from './mobile-relay-host-overlay-store'
import { seedUserDisconnectedHosts } from './host-user-disconnect'

const orphanedRelayCleanupsInFlight = new Set<string>()

function scheduleOrphanedRelayCleanupInBackground(args: {
  orphanHostIds: readonly string[]
  deleteUnpairedHostCredentials: (hostId: string, writeRevision: number) => Promise<void>
  removeOrphanOverlayIfUnpaired: (hostId: string) => Promise<void>
}): void {
  const hostIds = [...new Set(args.orphanHostIds)].filter(
    (hostId) => !orphanedRelayCleanupsInFlight.has(hostId)
  )
  if (hostIds.length === 0) {
    return
  }
  // Snapshot write revisions before yielding so a concurrent re-pair cannot be deleted by this pass.
  const orphanWriteRevisions = new Map(
    hostIds.map((hostId) => [hostId, getHostCredentialWriteRevision(hostId)])
  )
  for (const hostId of hostIds) {
    orphanedRelayCleanupsInFlight.add(hostId)
  }
  void scheduleOrphanedMobileRelayCleanup({
    hostIds,
    deleteCredential: (hostId) =>
      args.deleteUnpairedHostCredentials(hostId, orphanWriteRevisions.get(hostId) ?? 0),
    removeOverlay: args.removeOrphanOverlayIfUnpaired
  })
    .catch(() => undefined)
    .finally(() => {
      for (const hostId of hostIds) {
        orphanedRelayCleanupsInFlight.delete(hostId)
      }
    })
}

export async function loadHostListSnapshotData(args: {
  tokenCache: Map<string, string>
  getRevision: () => number
  deleteUnpairedHostCredentials: (hostId: string, writeRevision: number) => Promise<void>
  removeOrphanOverlayIfUnpaired: (hostId: string) => Promise<void>
}): Promise<HostListSnapshot> {
  // Batch AsyncStorage reads for host metadata and relay routing overlays into a single multiGet query.
  await waitForMobileRelayOverlayMutations()
  const readRevision = args.getRevision()
  const [rawHosts = null, rawOverlays = null] = await multiGetAsyncStorage([
    STORED_HOST_PROFILES_STORAGE_KEY,
    MOBILE_RELAY_HOST_OVERLAY_STORAGE_KEY
  ])
  const parsedHosts = parseStoredHostProfilesWithCompleteness(rawHosts)
  const overlays = parseMobileRelayHostOverlays(rawOverlays) ?? []
  if (!parsedHosts) {
    return { catalog: [], profiles: [], catalogAuthoritative: false }
  }
  const storedHosts = parsedHosts.hosts
  seedUserDisconnectedHosts(storedHosts)
  const overlayState = partitionMobileRelayHostRoutingState(
    overlays,
    new Set(storedHosts.map(({ id }) => id))
  )
  if (overlayState.orphanHostIds.length > 0) {
    // Cleanup only touches unpaired host ids; avoid blocking this catalog read on its storage writes.
    scheduleOrphanedRelayCleanupInBackground({
      orphanHostIds: overlayState.orphanHostIds,
      deleteUnpairedHostCredentials: args.deleteUnpairedHostCredentials,
      removeOrphanOverlayIfUnpaired: args.removeOrphanOverlayIfUnpaired
    })
  }
  // Before anything is read or kept of them. The orphan check above still needs every stored one.
  const storedFilter = await withoutOtherSignInsWithAuthority(storedHosts)
  const hosts = storedFilter.hosts
  if (hosts.length === 0) {
    return {
      catalog: [],
      profiles: [],
      catalogAuthoritative: parsedHosts.complete && storedFilter.authoritative
    }
  }
  // Overlap device-key and relay-bundle warm-ups with token reads so supervisor start hits the cache immediately.
  const deviceKeyWarmups = new Map(
    hosts.map(({ id }) => [id, readHostDeviceKey(id).catch(() => null)])
  )
  if (Platform.OS !== 'web') {
    for (const { id } of hosts) {
      if (overlayState.relays.has(id)) {
        void readMobileRelayCredentialBundle(id).catch(() => null)
      }
    }
  }
  const joined = await joinHostCatalogCredentials({
    storedHosts: hosts,
    relays: overlayState.relays,
    tokenCache: args.tokenCache,
    readToken: readHostDeviceToken,
    getRevision: args.getRevision
  })
  // Wait for every connectable profile's key read so immediate socket opens (including un-scrubbed keys) sign synchronously.
  const profileKeyWarmups = joined.profiles.flatMap(({ id }) => {
    const warmup = deviceKeyWarmups.get(id)
    return warmup ? [warmup] : []
  })
  if (profileKeyWarmups.length > 0) {
    await Promise.all(profileKeyWarmups)
  }
  if (readRevision === args.getRevision()) {
    seedHostInstallations(joined.profiles)
  }
  // Again, as the sign-in can end during those reads.
  const catalogFilter = await withoutOtherSignInsWithAuthority(joined.catalog)
  return {
    catalog: catalogFilter.hosts,
    profiles: catalogFilter.hosts.flatMap(({ profile }) => profile ?? []),
    catalogAuthoritative:
      parsedHosts.complete && storedFilter.authoritative && catalogFilter.authoritative
  }
}
