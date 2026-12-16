/**
 * The route partition a WSL host's in-app browser pages will use, resolved from the environment
 * record alone so a caller can seed it while no page or orcad connection is live.
 */
import { classifyRuntimeEnvironmentHost } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { browserAuthorityExecutionHostStorageIdentity } from '../identity/browser-execution-host-storage-identity'
import {
  deriveBrowserRoutePartitionStorageScope,
  type BrowserRoutePartitionIdentity
} from '../partitions/browser-route-identity'
import { isBrowserRoutePartitionRetiring } from '../partitions/browser-route-partition-retirement-gate'
import { currentBrowserRoutePartitionBindingStore } from '../partitions/browser-route-partition-binding-runtime'
import {
  resolveBrowserRoutePartitionBinding,
  type BrowserRoutePartitionMigrationStore
} from '../partitions/browser-route-partition-migration'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  retainCookieCopyPartition
} from '../partitions/browser-route-partition-retention'
import { releaseEvictedBrowserRoutePartitionStorage } from '../partitions/browser-route-partition-storage-dependencies'
import { derivePairedRuntimeBrowserAuthorityIdentity } from '../../client-hosts/leases/paired-runtime-browser-authority-identity'

// Only the per-process legacy identity reads the runtime id, and it is not used here.
const OFFLINE_AUTHORITY_RUNTIME_ID = 'wsl-move-offline'

export type WslHostBrowserRouteStorage = {
  orcaProfileId: string
  storageScope: string
  /** Survives re-pairs; pages find the jar through it. */
  authorityConnectionIdentity: string
  /** The current pairing's identity, which the binding keeps as its fingerprint for downgrades. */
  pairingAuthorityConnectionIdentity: string
}

export type WslHostBrowserRouteStorageResult =
  | { kind: 'stable'; storage: WslHostBrowserRouteStorage }
  | { kind: 'unavailable'; reason: 'destination-not-wsl-host' | 'no-stable-partition' }

/** `stable` only for a WSL host whose partition survives every orcad relaunch and re-pair. */
export function wslHostBrowserRouteStorage(
  orcaProfileId: string,
  environment: KnownRuntimeEnvironment
): WslHostBrowserRouteStorageResult {
  // Why first: without a deployment link the identity is pairing-scoped, so no host kind is stable.
  if (!environment.orcadDeployment) {
    return { kind: 'unavailable', reason: 'no-stable-partition' }
  }
  if (classifyRuntimeEnvironmentHost(environment).kind !== 'wsl') {
    return { kind: 'unavailable', reason: 'destination-not-wsl-host' }
  }
  const identity = derivePairedRuntimeBrowserAuthorityIdentity({
    orcaProfileId,
    environment,
    pairingRevision: environment.pairingRevision ?? environment.createdAt,
    authorityRuntimeId: OFFLINE_AUTHORITY_RUNTIME_ID,
    connection: getPreferredPairedRuntimeConnection(environment)
  })
  // Why: a pairing-scoped identity moves on the next orcad relaunch, stranding anything copied.
  if (identity.authorityConnectionIdentity === identity.pairingAuthorityConnectionIdentity) {
    return { kind: 'unavailable', reason: 'no-stable-partition' }
  }
  return {
    kind: 'stable',
    storage: {
      orcaProfileId,
      storageScope: deriveBrowserRoutePartitionStorageScope({
        orcaProfileId,
        environmentId: environment.id
      }),
      authorityConnectionIdentity: identity.authorityConnectionIdentity,
      pairingAuthorityConnectionIdentity: identity.pairingAuthorityConnectionIdentity
    }
  }
}

/** Pin existing (including adopted) and new names before any binding can evict another profile. */
export function reserveWslHostBrowserRoutePartitions(
  storage: WslHostBrowserRouteStorage,
  profileIds: readonly string[],
  eligible: (id: string, partition: string) => boolean = () => true
): { partitions: string[]; release: () => void } {
  const bindings = currentBrowserRoutePartitionBindingStore({
    isPartitionRetained: isBrowserRoutePartitionRetainedByAnyOwner
  })
  const executionHostIdentity = browserAuthorityExecutionHostStorageIdentity(storage.storageScope)
  const resolve = (browserProfileId: string, metadata?: BrowserRoutePartitionMigrationStore) => {
    const identity = (authorityConnectionIdentity: string): BrowserRoutePartitionIdentity => ({
      orcaProfileId: storage.orcaProfileId,
      browserProfileId,
      authorityConnectionIdentity,
      executionHostIdentity
    })
    return resolveBrowserRoutePartitionBinding({
      bindings: metadata ?? bindings,
      readOnly: !!metadata,
      identity: identity(storage.authorityConnectionIdentity),
      compatibleIdentity: identity(storage.pairingAuthorityConnectionIdentity),
      legacyIdentity: null,
      storageScope: storage.storageScope
    })
  }
  const partitions: string[] = []
  const releases: (() => void)[] = []
  const release = (): void => releases.forEach((done) => done())
  const evicted: string[] = []
  try {
    bindings.updateBatch(() => {
      // A skipped jar can have an evicted folder queued for deletion. Only admission checks disk.
      const entries = bindings.listBindings()
      const metadata: BrowserRoutePartitionMigrationStore = {
        get: (partition) => entries.get(partition)?.fingerprint ?? null,
        findPartitionByFingerprint: (fingerprint) =>
          bindings.findPartitionByFingerprint(fingerprint),
        rebind: () => {
          throw new Error('browser_route_partition_read_only')
        }
      }
      const destinations = new Map<string, string>()
      for (const id of profileIds) {
        const { partition } = resolve(id, metadata)
        partitions.push(partition)
        if (!eligible(id, partition)) {
          continue
        }
        if (isBrowserRoutePartitionRetiring(partition)) {
          throw new Error('browser_partition_cookie_copy_unavailable')
        }
        destinations.set(id, partition)
        releases.push(retainCookieCopyPartition(partition))
      }
      for (const [id, partition] of destinations) {
        const derived = resolve(id)
        const persisted = bindings.get(derived.partition)
        if (
          derived.partition !== partition ||
          (persisted !== null && persisted !== derived.bindingFingerprint)
        ) {
          throw new Error('browser_route_partition_binding_conflict')
        }
        if (persisted === null) {
          evicted.push(
            ...bindings.set(
              derived.partition,
              derived.bindingFingerprint,
              storage.storageScope,
              derived.aliasFingerprint
            )
          )
        } else {
          bindings.touch(derived.partition)
        }
      }
    })
    if (evicted.length) {
      void releaseEvictedBrowserRoutePartitionStorage(
        evicted,
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
    return { partitions, release }
  } catch (error) {
    release()
    throw error
  }
}
