import { whenBrowserRoutePartitionsReady } from './browser-route-partition-retirement-gate'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { errorMessage } from '#shared/errors/error-message'
import {
  deriveBrowserRoutePartitionStorageScope,
  deriveLocalSshBrowserRoutePartitionStorageScope
} from './browser-route-identity'
import { isBrowserRoutePartitionRetainedByAnyOwner } from './browser-route-partition-retention'
import {
  findBrowserRoutePartitionsForStorageScope,
  findOrphanedBrowserRoutePartitions,
  partitionDirectory,
  releaseBrowserRoutePartitionStorage,
  type BrowserRoutePartitionStorageDependencies
} from './browser-route-partition-storage-lifecycle'
import {
  browserRoutePartitionDirectoryKey,
  browserRoutePartitionPendingDeletesPath,
  deletePendingBrowserRoutePartitionDirectories
} from './browser-route-partition-pending-deletes'
import {
  activeBrowserRoutePartitionOrcaProfileId,
  currentBrowserRoutePartitionBindingFilePath
} from './browser-route-partition-binding-runtime'
import { browserRoutePartitionStorageDependencies } from './browser-route-partition-storage-dependencies'
import { getRuntimeEnvironmentRegistryRoot } from '../../../runtime/environments/catalog/runtime-environment-registry-root'

export type BrowserRoutePartitionStorageClear = {
  clearedPartitions: string[]
  livePartitions: string[]
}

// Require the SSH target list so uninitialized SSH state cannot make live storage look orphaned.
export async function collectOrphanedBrowserRoutePartitionStorage(
  listLocalSshTargetIds?: () => string[] | Promise<string[]>,
  liveLocalSshFingerprints?: (
    orcaProfileId: string,
    targetIds: readonly string[]
  ) => Promise<ReadonlyMap<string, string> | null>
): Promise<string[]> {
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    return []
  }
  const dependencies = browserRoutePartitionStorageDependencies(
    isBrowserRoutePartitionRetainedByAnyOwner,
    'cold'
  )
  reportStorageFailures(
    'deferred folder deletion',
    await deletePendingBrowserRoutePartitionDirectories({
      filePath: browserRoutePartitionPendingDeletesPath(
        currentBrowserRoutePartitionBindingFilePath()
      ),
      partitionDataRoot: dependencies.partitionDataRoot,
      // Re-read per entry: a partition bound while an earlier delete awaited must survive.
      isBound: (directory) => {
        const key = browserRoutePartitionDirectoryKey(directory)
        return [...dependencies.bindings.listBindings().keys()].some(
          (partition) =>
            browserRoutePartitionDirectoryKey(partitionDirectory(dependencies, partition)) === key
        )
      },
      removeDirectory: dependencies.removePartitionDirectory
    })
  )
  const liveStorageScopes = new Set(
    (await listEnvironments(getRuntimeEnvironmentRegistryRoot())).map((environment) =>
      deriveBrowserRoutePartitionStorageScope({ orcaProfileId, environmentId: environment.id })
    )
  )
  if (!listLocalSshTargetIds) {
    return []
  }
  const targetIdsResult = listLocalSshTargetIds()
  const targetIds = Array.isArray(targetIdsResult) ? targetIdsResult : await targetIdsResult
  const liveLocalSshScopes = new Set(
    targetIds.map((targetId) =>
      deriveLocalSshBrowserRoutePartitionStorageScope({ orcaProfileId, targetId })
    )
  )
  liveLocalSshScopes.forEach((scope) => liveStorageScopes.add(scope))
  const orphans = findOrphanedBrowserRoutePartitions(dependencies, liveStorageScopes)
  const fingerprints = await liveLocalSshFingerprints?.(orcaProfileId, targetIds)
  if (fingerprints) {
    for (const [partition, binding] of dependencies.bindings.listBindings()) {
      if (
        !dependencies.isPartitionLive(partition) &&
        binding.storageScope !== null &&
        liveLocalSshScopes.has(binding.storageScope) &&
        fingerprints.get(partition) !== binding.fingerprint &&
        !orphans.includes(partition)
      ) {
        orphans.push(partition)
      }
    }
  }
  if (orphans.length === 0) {
    return []
  }
  const released = await releaseBrowserRoutePartitionStorage(dependencies, orphans)
  reportStorageFailures('orphan collection', released.failures)
  return released.clearedPartitions
}

// Return still-live partitions separately so the caller can retry after teardown.
export async function clearBrowserRoutePartitionStorageForEnvironment(
  environmentId: string
): Promise<BrowserRoutePartitionStorageClear> {
  await whenBrowserRoutePartitionsReady()
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    return { clearedPartitions: [], livePartitions: [] }
  }
  const dependencies = storageDependencies()
  const partitions = findBrowserRoutePartitionsForStorageScope(
    dependencies,
    deriveBrowserRoutePartitionStorageScope({ orcaProfileId, environmentId })
  )
  if (partitions.length === 0) {
    return { clearedPartitions: [], livePartitions: [] }
  }
  const released = await releaseBrowserRoutePartitionStorage(dependencies, partitions)
  reportStorageFailures('environment removal', released.failures)
  return { clearedPartitions: released.clearedPartitions, livePartitions: released.livePartitions }
}

export async function clearBrowserRoutePartitionStorageForLocalSshTarget(
  targetId: string
): Promise<BrowserRoutePartitionStorageClear> {
  await whenBrowserRoutePartitionsReady()
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    return { clearedPartitions: [], livePartitions: [] }
  }
  const dependencies = storageDependencies()
  const partitions = findBrowserRoutePartitionsForStorageScope(
    dependencies,
    deriveLocalSshBrowserRoutePartitionStorageScope({ orcaProfileId, targetId })
  )
  if (partitions.length === 0) {
    return { clearedPartitions: [], livePartitions: [] }
  }
  const released = await releaseBrowserRoutePartitionStorage(dependencies, partitions)
  reportStorageFailures('ssh target removal', released.failures)
  return { clearedPartitions: released.clearedPartitions, livePartitions: released.livePartitions }
}

function storageDependencies(): BrowserRoutePartitionStorageDependencies {
  return browserRoutePartitionStorageDependencies(isBrowserRoutePartitionRetainedByAnyOwner)
}

function reportStorageFailures(stage: string, failures: readonly unknown[]): void {
  for (const failure of failures) {
    console.warn(`[browser-route-partition] ${stage} failed:`, errorMessage(failure))
  }
}
