import type { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type {
  BrowserRoutePartitionIdentity,
  DerivedBrowserRoutePartition
} from '../partitions/browser-route-identity'
import {
  resolveBrowserRoutePartitionBinding,
  type ResolvedBrowserRoutePartition
} from '../partitions/browser-route-partition-migration'
import {
  isBrowserRoutePartitionRetiring,
  waitForBrowserRoutePartitionRetirement
} from '../partitions/browser-route-partition-retirement-gate'
import type { BrowserRouteSessionRegistryDependencies } from './browser-route-session-registry-contract'
import type { BrowserRoutePreparePageInput } from './browser-route-session-state'

function candidateRoutePartitions(
  dependencies: BrowserRouteSessionRegistryDependencies,
  input: BrowserRoutePreparePageInput,
  derivePartition: (identity: BrowserRoutePartitionIdentity) => DerivedBrowserRoutePartition
): string[] {
  const derived = derivePartition(input.identity)
  const compatible = input.compatibleIdentity ? derivePartition(input.compatibleIdentity) : derived
  const candidates = new Set<string>([derived.partition])
  const bound = dependencies.bindingStore.findPartitionByFingerprint(derived.bindingFingerprint)
  if (bound) {
    candidates.add(bound)
  }
  if (compatible.bindingFingerprint !== derived.bindingFingerprint) {
    const compatibleBound = dependencies.bindingStore.findPartitionByFingerprint(
      compatible.bindingFingerprint
    )
    if (compatibleBound) {
      candidates.add(compatibleBound)
    }
  }
  if (input.legacyIdentity) {
    candidates.add(derivePartition(input.legacyIdentity).partition)
  }
  return [...candidates]
}

/** Waits for any in-flight retirement of candidate partitions before resolving the binding. */
export async function resolveBrowserRouteSessionPartitionAfterRetirement(
  dependencies: BrowserRouteSessionRegistryDependencies,
  input: BrowserRoutePreparePageInput,
  derivePartition: (identity: BrowserRoutePartitionIdentity) => DerivedBrowserRoutePartition,
  onWaited: () => void,
  metadata?: BrowserClientProfileMetadata
): Promise<ResolvedBrowserRoutePartition> {
  dependencies.validateProfile(input.identity.browserProfileId, metadata)
  let waited = false
  for (;;) {
    const retiring = candidateRoutePartitions(dependencies, input, derivePartition).filter(
      isBrowserRoutePartitionRetiring
    )
    if (retiring.length === 0) {
      break
    }
    waited = true
    await Promise.all(retiring.map(waitForBrowserRoutePartitionRetirement))
  }
  if (waited) {
    onWaited()
    dependencies.validateProfile(input.identity.browserProfileId, metadata)
  }
  return resolveBrowserRouteSessionPartition(dependencies, input, derivePartition)
}

export function resolveBrowserRouteSessionPartition(
  dependencies: BrowserRouteSessionRegistryDependencies,
  input: BrowserRoutePreparePageInput,
  derivePartition: (identity: BrowserRoutePartitionIdentity) => DerivedBrowserRoutePartition
): ResolvedBrowserRoutePartition {
  const derived = resolveBrowserRoutePartitionBinding({
    bindings: dependencies.bindingStore,
    identity: input.identity,
    ...(input.compatibleIdentity ? { compatibleIdentity: input.compatibleIdentity } : {}),
    legacyIdentity: input.legacyIdentity ?? null,
    storageScope: input.storageScope,
    derivePartition
  })
  const persisted = dependencies.bindingStore.get(derived.partition)
  if (persisted !== null && persisted !== derived.bindingFingerprint) {
    throw new Error('browser_route_partition_binding_conflict')
  }
  return derived
}

// Write binding metadata before preparing storage; evictions need separate storage cleanup.
export function persistBrowserRouteSessionBinding(
  dependencies: BrowserRouteSessionRegistryDependencies,
  derived: ResolvedBrowserRoutePartition,
  storageScope: string
): void {
  if (dependencies.bindingStore.get(derived.partition) !== null) {
    dependencies.bindingStore.touch(derived.partition)
    return
  }
  const evicted = dependencies.bindingStore.set(
    derived.partition,
    derived.bindingFingerprint,
    storageScope,
    derived.aliasFingerprint
  )
  if (evicted.length > 0) {
    dependencies.releaseEvictedPartitions?.(evicted)
  }
}
