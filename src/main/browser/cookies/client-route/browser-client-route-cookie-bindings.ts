import {
  clientHostCookieTargetKey,
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'
import { currentBrowserRoutePartitionBindingStore } from '../../routing/partitions/browser-route-partition-binding-runtime'
import { resolveBrowserRoutePartitionBinding } from '../../routing/partitions/browser-route-partition-migration'
import { isBrowserRoutePartitionRetainedByAnyOwner } from '../../routing/partitions/browser-route-partition-retention'
import { releaseEvictedBrowserRoutePartitionStorage } from '../../routing/partitions/browser-route-partition-storage-dependencies'
import { validateBrowserRouteProfile } from '../../routing/sessions/browser-route-profile-validation'
import type { ClientHostRouteIdentity as ClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'

export function deriveRoutePartition(
  routeIdentity: ClientRouteIdentity,
  browserProfileId: string,
  bindings = currentBrowserRoutePartitionBindingStore(),
  readOnly = true
): ReturnType<typeof resolveBrowserRoutePartitionBinding> {
  return resolveBrowserRoutePartitionBinding({
    bindings,
    readOnly,
    identity: {
      orcaProfileId: routeIdentity.orcaProfileId,
      browserProfileId,
      authorityConnectionIdentity: routeIdentity.authorityConnectionIdentity,
      executionHostIdentity: routeIdentity.executionHostIdentity
    },
    compatibleIdentity: {
      orcaProfileId: routeIdentity.orcaProfileId,
      browserProfileId,
      authorityConnectionIdentity: routeIdentity.pairingAuthorityConnectionIdentity,
      executionHostIdentity: routeIdentity.executionHostIdentity
    },
    legacyIdentity: {
      orcaProfileId: routeIdentity.orcaProfileId,
      browserProfileId,
      authorityConnectionIdentity: routeIdentity.legacyAuthorityConnectionIdentity,
      executionHostIdentity: routeIdentity.legacyExecutionHostIdentity
    },
    storageScope: routeIdentity.storageScope
  })
}

export function clientGoogleCookieClearTarget(
  environmentId: string,
  profileId: string,
  identity: ClientRouteIdentity
) {
  const { partition, bindingFingerprint } = deriveRoutePartition(identity, profileId)
  const epoch = readCookieTargetEpoch(clientHostCookieTargetKey(environmentId))
  return {
    profileId,
    environmentId,
    pairingRevision: identity.pairingRevision,
    partition,
    routeIdentity: JSON.stringify([identity, bindingFingerprint, epoch])
  }
}

/** The jar a page or import already bound for this profile on the route; null when none has. Read-only, including for legacy bindings. */
export function boundRoutePartition(
  routeIdentity: ClientRouteIdentity,
  browserProfileId: string
): string | null {
  const bindings = currentBrowserRoutePartitionBindingStore()
  const derived = deriveRoutePartition(routeIdentity, browserProfileId, bindings)
  const persisted = bindings.get(derived.partition)
  if (persisted === null) {
    return null
  }
  if (persisted !== derived.bindingFingerprint) {
    throw new Error('browser_route_partition_binding_conflict')
  }
  return derived.partition
}

export function bindRoutePartition(
  routeIdentity: ClientRouteIdentity,
  browserProfileId: string,
  profile?: unknown
): string {
  validateBrowserRouteProfile(browserProfileId, profile)
  const bindings = currentBrowserRoutePartitionBindingStore({
    isPartitionRetained: isBrowserRoutePartitionRetainedByAnyOwner
  })
  const derived = deriveRoutePartition(routeIdentity, browserProfileId, bindings, false)
  const persisted = bindings.get(derived.partition)
  if (persisted === null) {
    const evicted = bindings.set(
      derived.partition,
      derived.bindingFingerprint,
      routeIdentity.storageScope,
      derived.aliasFingerprint
    )
    if (evicted.length > 0) {
      void releaseEvictedBrowserRoutePartitionStorage(
        evicted,
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
  } else if (persisted !== derived.bindingFingerprint) {
    throw new Error('browser_route_partition_binding_conflict')
  }
  return derived.partition
}
