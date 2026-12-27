import { session } from 'electron'
import { rm } from 'node:fs/promises'
import {
  releaseBrowserRoutePartitionStorage,
  type BrowserRoutePartitionStorageDependencies
} from './browser-route-partition-storage-lifecycle'
import {
  currentBrowserRoutePartitionBindingFilePath,
  currentBrowserRoutePartitionBindingStore,
  routePartitionDataRoot
} from './browser-route-partition-binding-runtime'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { retireBrowserExtensionRouteProfile } from '../../extensions/profile-sessions/browser-extension-route-profiles'
import {
  forgetBrowserRoutePartitionSessionCookies,
  releaseRetiredRoutePartitions
} from '../../cookies/session-restore/browser-session-cookie-route-restore'
import {
  browserRoutePartitionPendingDeletesPath,
  queueBrowserRoutePartitionDirectoryDelete
} from './browser-route-partition-pending-deletes'
import { errorMessage } from '../../../../shared/errors/error-message'

/**
 * `live`: this run may have loaded the session, so its data is cleared through Chromium and the
 * folder is queued for the next start. `cold`: startup, before sessions load, so the folder goes now.
 */
export function browserRoutePartitionStorageDependencies(
  isPartitionLive: (partition: string) => boolean,
  mode: 'live' | 'cold' = 'live'
): BrowserRoutePartitionStorageDependencies {
  const partitionDataRoot = routePartitionDataRoot()
  return {
    bindings: currentBrowserRoutePartitionBindingStore(),
    partitionDataRoot,
    isPartitionLive,
    clearPartitionStorage: async (partition) => {
      await forgetBrowserRoutePartitionSessionCookies(partition)
      await import('../../cookies/refresh/browser-cookie-import-record')
        .then(({ forgetCookieImportRecord }) => forgetCookieImportRecord(partition))
        .catch(() => {})
      if (isPartitionLive(partition)) {
        return
      }
      // Why before the wipe: a running extension would write to storage again after it.
      await retireBrowserExtensionRouteProfile(partition)
      if (isPartitionLive(partition)) {
        return
      }
      // Why not when cold: `fromPartition` would load the session and lock the folder it deletes.
      if (mode === 'live') {
        const partitionSession = session.fromPartition(partition)
        await partitionSession.clearStorageData()
        await partitionSession.clearCache()
        browserSessionRegistry.clearRoutePartitionPolicies(partition)
      }
      void import('../../cookies/sign-in-import/browser-sign-in-import-memory')
        .then(({ forgetSignInImportPartition }) => forgetSignInImportPartition(partition, true))
        .catch(() => {})
    },
    releaseRetiredPartitions: releaseRetiredRoutePartitions,
    removePartitionDirectory: async (directory) => {
      if (mode === 'live') {
        await queueBrowserRoutePartitionDirectoryDelete(
          browserRoutePartitionPendingDeletesPath(currentBrowserRoutePartitionBindingFilePath()),
          directory
        )
        return
      }
      await rm(directory, { recursive: true, force: true })
    }
  }
}

// Recheck liveness after eviction because a partition may have been prepared again.
export async function releaseEvictedBrowserRoutePartitionStorage(
  partitions: readonly string[],
  isPartitionLive: (partition: string) => boolean
): Promise<void> {
  if (partitions.length === 0) {
    return
  }
  const released = await releaseBrowserRoutePartitionStorage(
    browserRoutePartitionStorageDependencies(isPartitionLive),
    partitions
  )
  for (const failure of released.failures) {
    console.warn('[browser-route-partition] binding eviction failed:', errorMessage(failure))
  }
}
