import { deferRoutePartitionCleanup } from './browser-route-partition-blocked-cleanup'
import {
  bumpCookieTargetEpoch,
  clientHostCookieTargetKey
} from '../../cookies/refresh/browser-cookie-import-record'
import { readSavedRuntimeEnvironmentIds } from '../../../ipc/runtime-environments/catalog/runtime-environment-saved-ids'
import {
  deriveBrowserRoutePartitionStorageScope,
  deriveLocalSshBrowserRoutePartitionStorageScope
} from './browser-route-identity'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  whenRoutePartitionIdle
} from './browser-route-partition-retention'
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
import { getRuntimeEnvironmentRegistryRoot } from '../../../ipc/runtime-environments/catalog/runtime-environment-registry-root'

export type BrowserRoutePartitionStorageClear = {
  clearedPartitions: string[]
  livePartitions: string[]
}

// Require the SSH target list so uninitialized SSH state cannot make live storage look orphaned.
export async function collectOrphanedBrowserRoutePartitionStorage(
  pending: readonly string[],
  listLocalSshTargetIds?: () => string[]
): Promise<string[]> {
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    return []
  }
  const dependencies = browserRoutePartitionStorageDependencies(
    isBrowserRoutePartitionRetainedByAnyOwner,
    'cold'
  )
  if (pending.length > 0) {
    const retried = await releaseBrowserRoutePartitionStorage(dependencies, pending)
    reportStorageFailures('blocked partition cleanup', retried.failures)
  }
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
  const savedIds = await readSavedRuntimeEnvironmentIds(getRuntimeEnvironmentRegistryRoot())
  if (!savedIds || !listLocalSshTargetIds) {
    return []
  }
  const liveStorageScopes = new Set(
    [...savedIds].map((environmentId) =>
      deriveBrowserRoutePartitionStorageScope({ orcaProfileId, environmentId })
    )
  )
  for (const targetId of listLocalSshTargetIds()) {
    liveStorageScopes.add(
      deriveLocalSshBrowserRoutePartitionStorageScope({ orcaProfileId, targetId })
    )
  }
  const orphans = findOrphanedBrowserRoutePartitions(dependencies, liveStorageScopes)
  if (orphans.length === 0) {
    return []
  }
  const released = await releaseBrowserRoutePartitionStorage(dependencies, orphans)
  reportStorageFailures('orphan collection', released.failures)
  return released.clearedPartitions
}

export async function clearBrowserRoutePartitionStorageForEnvironment(
  environmentId: string
): Promise<BrowserRoutePartitionStorageClear> {
  bumpCookieTargetEpoch(clientHostCookieTargetKey(environmentId))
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
  // A preparing page, guest or copy may outlive host teardown. Fence every jar before the sweep.
  const markers = await Promise.allSettled(partitions.map(deferRoutePartitionCleanup))
  const released = await releaseBrowserRoutePartitionStorage(dependencies, partitions)
  for (const partition of released.livePartitions) {
    whenRoutePartitionIdle(partition, () => {
      void releaseBrowserRoutePartitionStorage(dependencies, [partition])
        .then((result) => reportStorageFailures('last release', result.failures))
        .catch((error) => reportStorageFailures('last release', [error]))
    })
  }
  const failures = markers.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  reportStorageFailures('environment removal', [...failures, ...released.failures])
  if (failures.length) {
    throw new AggregateError(failures, 'Could not queue browser storage cleanup')
  }
  return { clearedPartitions: released.clearedPartitions, livePartitions: released.livePartitions }
}

export async function clearBrowserRoutePartitionStorageForLocalSshTarget(
  targetId: string
): Promise<BrowserRoutePartitionStorageClear> {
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
  // Only a completed wipe removes its marker. Live or failed jars stay fenced across restarts.
  const markers = await Promise.allSettled(partitions.map(deferRoutePartitionCleanup))
  const released = await releaseBrowserRoutePartitionStorage(dependencies, partitions)
  const failures = markers.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  reportStorageFailures('ssh target removal', [...failures, ...released.failures])
  if (failures.length) {
    throw new AggregateError(failures, 'Could not queue SSH browser storage cleanup')
  }
  return { clearedPartitions: released.clearedPartitions, livePartitions: released.livePartitions }
}

function storageDependencies(): BrowserRoutePartitionStorageDependencies {
  return browserRoutePartitionStorageDependencies(isBrowserRoutePartitionRetainedByAnyOwner)
}

function reportStorageFailures(stage: string, failures: readonly unknown[]): void {
  for (const failure of failures) {
    console.warn(
      `[browser-route-partition] ${stage} failed:`,
      failure instanceof Error ? failure.message : String(failure)
    )
  }
}
