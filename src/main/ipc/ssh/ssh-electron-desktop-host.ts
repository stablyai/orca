import { powerMonitor, type BrowserWindow } from 'electron'
import { loadBrowserHub } from '../../browser/hub/browser-hub-loader'
import type { SshDesktopHost } from '../../ssh/application/ssh-desktop-host'
import { fullAppWindows, hasFullTrustWindow } from '../../window/app-window-registry'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'

export function createElectronSshDesktopHost(
  getMainWindow: () => BrowserWindow | null
): SshDesktopHost {
  const fallbackWindow = (): BrowserWindow | null => {
    const win = getMainWindow()
    return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : null
  }
  return {
    publish(channel, payload) {
      if (fullAppWindows().length > 0) {
        sendToAllFullWindows(channel, payload)
        return true
      }
      const win = fallbackWindow()
      if (!win) {
        return false
      }
      win.webContents.send(channel, payload)
      return true
    },
    hasDocument: () => hasFullTrustWindow() || fallbackWindow() !== null,
    reposChanged: () => notifyReposChanged(getMainWindow()),
    onHostResume(listener) {
      powerMonitor.on('resume', listener)
      // macOS/Windows lock without sleep can still drop VPN routes.
      powerMonitor.on('unlock-screen', listener)
      return () => {
        powerMonitor.off('resume', listener)
        powerMonitor.off('unlock-screen', listener)
      }
    },
    loadRuntimeTransports: () => import('../../runtime/environments/saved-runtime-environments'),
    clearTargetBrowserStorage
  }
}

export async function clearTargetBrowserStorage(targetId: string): Promise<void> {
  await loadBrowserHub()
  const [partitions, storage] = await Promise.all([
    import('../../browser/routing/local-host-partitions/local-ssh-browser-partitions'),
    import('../../browser/routing/partitions/browser-route-partition-storage-runtime')
  ])
  await partitions.releaseLocalSshBrowserPartitionsForTarget(targetId)
  await storage.clearBrowserRoutePartitionStorageForLocalSshTarget(targetId)
  // A prepare can re-register during removal; sweep again after the release/clear race.
  await new Promise((resolve) => setTimeout(resolve, 500))
  await partitions.releaseLocalSshBrowserPartitionsForTarget(targetId)
  await storage.clearBrowserRoutePartitionStorageForLocalSshTarget(targetId)
}
