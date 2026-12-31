import { broadcastToAllWindows } from '../../../host/full-window-broadcast-port'
import { RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL } from '#shared/remote-runtime/host-catalog/runtime-environment-catalog-channel'
import { retireMobileDesktopRelayEnvironment } from '../../../runtime/environments/mobile-relay/runtime-environment-mobile-relay-hosts'
import { hasLoadedPairedRuntimeBrowserClientHosts } from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { setSavedServerDesktopRetirement } from '../../../runtime/environments/saved-runtime-environments'
import { setRemovedServerStorageRetirement } from '../../../runtime/environments/catalog/runtime-environment-removal-cleanup'
import { loadBrowserHub } from '../../../browser/hub/browser-hub-loader'
import { retireBrowserRoutePartitionStorageForEnvironment } from '../../../browser/routing/partitions/browser-route-partition-storage-retirement'

setSavedServerDesktopRetirement({ retireMobileDesktopRelayEnvironment, retireBrowserClientHost })
setRemovedServerStorageRetirement(retireServerStorage)

async function retireBrowserClientHost(environmentId: string): Promise<void> {
  if (!hasLoadedPairedRuntimeBrowserClientHosts()) {
    return
  }
  const { retirePairedRuntimeBrowserClientHostEnvironment } =
    await import('../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
  return retirePairedRuntimeBrowserClientHostEnvironment(
    environmentId,
    new Error('Runtime environment transport was invalidated')
  ).then(
    () => undefined,
    (error) => {
      console.warn('[runtime-environments] browser client host retirement failed:', error)
    }
  )
}

export function retireServerStorage(environmentId: string, retiring: Promise<void>): void {
  // Explicit removal retires browser storage after client hosts release their live partitions.
  void retireBrowserRoutePartitionStorageForEnvironment({
    environmentId,
    whenClientHostClosed: retiring,
    clearStorage: async (id) => {
      // Route sessions live in the browser hub; load it so their storage is cleared, not skipped.
      await loadBrowserHub()
      const { clearBrowserRoutePartitionStorageForEnvironment } =
        await import('../../../browser/routing/partitions/browser-route-partition-storage-runtime')
      return clearBrowserRoutePartitionStorageForEnvironment(id)
    },
    onError: (error) => {
      console.warn('[runtime-environments] browser partition storage clear failed:', error)
    }
  }).catch((error) => {
    console.warn('[runtime-environments] browser partition storage clear failed:', error)
  })
}

export function publishRuntimeEnvironmentCatalogChanged(): void {
  broadcastToAllWindows(RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL)
}
