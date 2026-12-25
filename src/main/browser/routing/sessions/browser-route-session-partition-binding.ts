import type { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { bindingAnswersTo } from '../partitions/browser-route-partition-binding-file'
import type {
  BrowserRoutePartitionIdentity,
  DerivedBrowserRoutePartition
} from '../partitions/browser-route-identity'
import {
  resolveBrowserRoutePartitionBinding,
  type ResolvedBrowserRoutePartition
} from '../partitions/browser-route-partition-migration'
import {
  hasRetiringBrowserRoutePartitions,
  isBrowserRoutePartitionRetiring,
  listRetiringBrowserRoutePartitions,
  waitForBrowserRoutePartitionRetirement,
  whenBrowserRoutePartitionsReady
} from '../partitions/browser-route-partition-retirement-gate'
import type { BrowserRouteSessionRegistryDependencies } from './browser-route-session-registry-contract'
import type { BrowserRoutePreparePageInput } from './browser-route-session-state'

function retiringBoundRoutePartitions(
  dependencies: BrowserRouteSessionRegistryDependencies,
  derivedFingerprint: string,
  compatibleFingerprint: string
): string[] {
  const fingerprints =
    compatibleFingerprint === derivedFingerprint
      ? [derivedFingerprint]
      : [derivedFingerprint, compatibleFingerprint]
  // One binding-store read covers both fingerprints against only currently retiring partitions.
  const bindings = dependencies.bindingStore.listBindings()
  const matches: string[] = []
  for (const partition of listRetiringBrowserRoutePartitions()) {
    const binding = bindings.get(partition)
    if (binding && fingerprints.some((fingerprint) => bindingAnswersTo(binding, fingerprint))) {
      matches.push(partition)
    }
  }
  return matches
}

/** Waits for any in-flight retirement of candidate partitions before resolving the binding. */
export async function resolveBrowserRouteSessionPartitionAfterRetirement(
  dependencies: BrowserRouteSessionRegistryDependencies,
  input: BrowserRoutePreparePageInput,
  derivePartition: (identity: BrowserRoutePartitionIdentity) => DerivedBrowserRoutePartition,
  onWaited: () => void,
  metadata?: BrowserClientProfileMetadata
): Promise<ResolvedBrowserRoutePartition> {
  const cleanup = whenBrowserRoutePartitionsReady()
  if (cleanup) {
    await cleanup
    onWaited()
  }
  dependencies.validateProfile(input.identity.browserProfileId, metadata)
  if (!hasRetiringBrowserRoutePartitions()) {
    return resolveBrowserRouteSessionPartition(dependencies, input, derivePartition)
  }
  const derived = derivePartition(input.identity)
  const compatible = input.compatibleIdentity ? derivePartition(input.compatibleIdentity) : derived
  const directPartitions = input.legacyIdentity
    ? [...new Set([derived.partition, derivePartition(input.legacyIdentity).partition])]
    : [derived.partition]
  let waited = false
  while (hasRetiringBrowserRoutePartitions()) {
    const directRetiring = directPartitions.filter(isBrowserRoutePartitionRetiring)
    const retiring =
      directRetiring.length > 0
        ? directRetiring
        : retiringBoundRoutePartitions(
            dependencies,
            derived.bindingFingerprint,
            compatible.bindingFingerprint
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
